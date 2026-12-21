import { and, asc, count, eq, gt, gte, isNotNull, isNull, lte, max, min, notInArray, sql } from 'drizzle-orm';
import { abuseReports, deskOutbox } from '@/db/schema';
import type { Tx } from '@/lib/admin/common';
import { clockOf, DAY_MS, logFailure, timeLeft, type TimeBudget } from '@/lib/cron/common';
import { notifyAdmin } from '@/lib/mail/notify';
import { adminDeskGaveUp, adminDeskUnauthorized, type DeskGaveUp } from '@/lib/mail/templates';
import { dashOrigin, dashUrl } from '@/lib/origins';
import type { Deps } from '@/lib/pods/service';
import { signBody } from './sign';

/**
 * Delivery of abuse reports and admin decisions to Podu Desk (signed server-to-server calls).
 * Owner: "Never lose a report; never block the reporter." A row is queued in the same transaction as the report (or
 * the decision), tried once right after the commit, and retried by the 5-minute sync cron with backoff. The secret and
 * the URL come from the environment; neither is ever logged. Only short error codes are stored (http_503, timeout).
 */

export const DESK_TIMEOUT_MS = 5000;
/** A claimed row is invisible to other senders this long (a crashed send is retried after it). */
const LEASE_MS = 120_000;
/** Minutes to wait after failure n (1-based); the last value repeats. */
const BACKOFF_MIN = [1, 5, 15, 60];
/** A row still failing this long after its first real try, and after at least GIVE_UP_ATTEMPTS tries, is given up. */
export const GIVE_UP_MS = 3 * DAY_MS;
const GIVE_UP_ATTEMPTS = 3;
/** The desk accepts adminUrl only on this origin; production refuses to send with any other. */
const PROD_DASH_ORIGIN = 'https://dash.podu.dev';
/** Serialises the "signature refused" alert check across concurrent senders (transaction-scoped advisory lock). */
const ALERT_LOCK = sql`select pg_advisory_xact_lock(hashtext('desk_outbox:401_alert'))`;
/** At most one "signature refused" admin alert per this period, across all rows. */
const ALERT_EVERY_MS = DAY_MS;
const DEFAULT_RETRY_AFTER_S = 60;
const MAX_RETRY_AFTER_S = 3600;
/** The sync cron's fixed slice for the outbox. */
export const DRAIN_BUDGET_MS = 10_000;
export const DRAIN_MAX_ROWS = 25;
/** Retry outcomes in a row after which a drain stops (the desk is down; don't spend the run on timeouts). */
const MAX_RETRY_STREAK = 3;
const NOTE_MAX = 2000;

export type DeskConfig = { url: string; secret: string };
export type OutboxRow = typeof deskOutbox.$inferSelect;
type ReportRow = typeof abuseReports.$inferSelect;
type DeskDeps = Pick<Deps, 'db' | 'now' | 'mailer' | 'desk'>;
export type Decision = 'taken_down' | 'dismissed';
/** held: a status row whose report row is not delivered yet. busy: another sender holds the row. */
export type SendOutcome = 'sent' | 'retry' | 'rate_limited' | 'gave_up' | 'held' | 'busy' | 'not_configured';
export type DeskSummary = { sent: number; retried: number; gaveUp: number; pending: number; notConfigured: boolean };
export type DeskStatus = { configured: boolean; pending: number; oldestPendingAt: string | null; gaveUp: number; lastSentAt: string | null; lastError: string | null };
export type DrainOptions = TimeBudget & { maxRows?: number; fetchImpl?: typeof fetch; timeoutMs?: number };

/**
 * PODU_DESK_INTAKE_URL (https, no credentials, query or hash; a trailing slash dropped) and PODU_DESK_INTAKE_SECRET
 * (32+ characters), or null. Also null when the dashboard origin (for adminUrl) is unusable: on Vercel production it
 * must be exactly https://dash.podu.dev (the desk refuses any other); elsewhere any https origin. Null keeps rows queued.
 */
export function deskConfig(): DeskConfig | null {
  const raw = process.env.PODU_DESK_INTAKE_URL?.trim() ?? '';
  const secret = process.env.PODU_DESK_INTAKE_SECRET?.trim() ?? '';
  if (!raw || secret.length < 32) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null;
  const dash = dashOrigin();
  if (process.env.VERCEL_ENV === 'production' ? dash !== PROD_DASH_ORIGIN : !dash.startsWith('https://')) return null;
  return { url: raw.replace(/\/+$/, ''), secret };
}

/**
 * The stored new-report body: the contract fields except adminUrl, which is added at send time (wireBody) from the
 * dashboard origin of that moment, so a row queued under another origin is never sent with a stale link.
 * reporterEmail is left out when the reporter gave none.
 */
export function reportBody(r: Pick<ReportRow, 'id' | 'podName' | 'reason' | 'details' | 'reporterEmail' | 'createdAt'>): Record<string, unknown> {
  return {
    reportId: String(r.id),
    podName: r.podName,
    reason: r.reason,
    details: r.details,
    ...(r.reporterEmail ? { reporterEmail: r.reporterEmail } : {}),
    createdAt: r.createdAt.toISOString(),
  };
}

/**
 * The exact object sent: a report row gets adminUrl now (overwriting any stored one); a status row gets reportId (the
 * id in its path) now, so rows queued before the field existed carry it too. The signature covers only the body, so
 * the id in it binds a signed status call to one report (contract: no cross-report replay).
 */
function wireBody(row: OutboxRow): Record<string, unknown> {
  if (row.kind === 'report') return { ...row.body, adminUrl: dashUrl(`/admin/reports/${row.reportId}`) };
  return { ...row.body, reportId: String(row.reportId) };
}

/** Queues the new-report call in the caller's transaction (the one that inserted the report). No-op if already queued. */
export async function queueReport(tx: Tx, report: ReportRow, queuedAt: Date = report.createdAt): Promise<OutboxRow | undefined> {
  const [row] = await tx
    .insert(deskOutbox)
    .values({ reportId: report.id, kind: 'report', body: reportBody(report), nextAttemptAt: queuedAt, createdAt: queuedAt })
    .onConflictDoNothing({ target: [deskOutbox.reportId, deskOutbox.kind] })
    .returning();
  return row;
}

/**
 * Queues the decision call in the caller's transaction. A report with no report row yet (made before the outbox) gets
 * one first, so the desk knows the report before its decision. A later decision replaces the body and sends again.
 * Returns the rows it queued, in delivery order (for deliverNow).
 */
export async function queueStatus(tx: Tx, reportId: number, decision: Decision, note: string | undefined, now: Date): Promise<OutboxRow[]> {
  const [rep] = await tx.select().from(abuseReports).where(eq(abuseReports.id, reportId));
  if (!rep) return [];
  const first = await queueReport(tx, rep, now);
  const text = note?.trim().slice(0, NOTE_MAX);
  const body = { decision, ...(text ? { note: text } : {}) };
  const [row] = await tx
    .insert(deskOutbox)
    .values({ reportId, kind: 'status', body, nextAttemptAt: now, createdAt: now })
    .onConflictDoUpdate({
      target: [deskOutbox.reportId, deskOutbox.kind],
      set: { body, attempts: 0, firstAttemptAt: null, nextAttemptAt: now, sentAt: null, gaveUpAt: null, lastError: null, alertedAt: null, createdAt: now },
    })
    .returning();
  return first ? [first, row] : [row];
}

type Answer = { kind: 'ok' } | { kind: 'retry'; code: string; waitMs?: number; rateLimited?: boolean } | { kind: 'permanent'; code: string } | { kind: 'unauthorized'; code: string };

function retryAfterMs(header: string | null, now: Date): number {
  let s = DEFAULT_RETRY_AFTER_S;
  const v = header?.trim() ?? '';
  if (/^\d+$/.test(v)) s = Number(v);
  else if (v) {
    const at = Date.parse(v);
    if (!Number.isNaN(at)) s = Math.ceil((at - now.getTime()) / 1000);
  }
  return Math.min(MAX_RETRY_AFTER_S, Math.max(1, s)) * 1000;
}

/** One signed POST. The body string is made once; the same string is signed and sent. Never throws. */
async function post(deps: DeskDeps, cfg: DeskConfig, row: OutboxRow): Promise<Answer> {
  const url = row.kind === 'report' ? cfg.url : `${cfg.url}/${encodeURIComponent(String(row.reportId))}/status`;
  const body = JSON.stringify(wireBody(row));
  const ts = Math.floor(clockOf(deps).getTime() / 1000);
  const fetchImpl = deps.desk?.fetchImpl ?? fetch;
  const ctrl = new AbortController();
  // The race also ends a fetch that ignores its abort signal.
  const aborted = new Promise<never>((_, reject) => ctrl.signal.addEventListener('abort', () => reject(new Error('timeout'))));
  const timer = setTimeout(() => ctrl.abort(), deps.desk?.timeoutMs ?? DESK_TIMEOUT_MS);
  let res: Response;
  try {
    res = await Promise.race([
      fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Podu-Timestamp': String(ts), 'X-Podu-Signature': signBody(cfg.secret, ts, body) },
        body,
        signal: ctrl.signal,
        redirect: 'manual',
        cache: 'no-store',
      }),
      aborted,
    ]);
  } catch {
    return { kind: 'retry', code: ctrl.signal.aborted ? 'timeout' : 'network' };
  } finally {
    clearTimeout(timer);
  }
  await res.body?.cancel().catch(() => {});
  const code = `http_${res.status}`;
  if (res.status === 200 || res.status === 201) return { kind: 'ok' };
  if (res.status === 429) return { kind: 'retry', code, waitMs: retryAfterMs(res.headers.get('retry-after'), clockOf(deps)), rateLimited: true };
  if (res.status === 400 || res.status === 404 || res.status === 413) return { kind: 'permanent', code };
  if (res.status === 401) return { kind: 'unauthorized', code };
  return { kind: 'retry', code };
}

const open = (id: number) => and(eq(deskOutbox.id, id), isNull(deskOutbox.sentAt), isNull(deskOutbox.gaveUpAt));

async function podNameOf(deps: DeskDeps, row: OutboxRow): Promise<string | null> {
  if (row.kind === 'report') return typeof row.body.podName === 'string' ? row.body.podName : null;
  const [rep] = await deps.db.select({ body: deskOutbox.body }).from(deskOutbox).where(and(eq(deskOutbox.reportId, row.reportId), eq(deskOutbox.kind, 'report')));
  return typeof rep?.body.podName === 'string' ? rep.body.podName : null;
}

/**
 * Marks the claimed row given up (only if still ours) and records it for the admin mail: into `gaveUp` when the
 * caller collects a run's give-ups (one mail per run), else mailed at once.
 */
async function giveUp(deps: DeskDeps, row: OutboxRow, code: string, gaveUp?: DeskGaveUp[]): Promise<void> {
  const [done] = await deps.db
    .update(deskOutbox)
    .set({ gaveUpAt: clockOf(deps), lastError: code })
    .where(and(open(row.id), eq(deskOutbox.attempts, row.attempts)))
    .returning({ id: deskOutbox.id });
  if (!done) return;
  const item = { reportId: row.reportId, podName: await podNameOf(deps, row), lastError: code };
  if (gaveUp) gaveUp.push(item);
  else await mailGaveUp(deps, [item]);
}

async function mailGaveUp(deps: DeskDeps, items: DeskGaveUp[]): Promise<void> {
  if (items.length) await notifyAdmin(deps, adminDeskGaveUp(items));
}

/**
 * The signature-refused alert: at most one per day across all rows. The check and the marker write run under one
 * advisory lock, so concurrent senders can't both see "no alert yet".
 */
async function alertUnauthorized(deps: DeskDeps, row: OutboxRow): Promise<void> {
  const now = clockOf(deps);
  const since = new Date(now.getTime() - ALERT_EVERY_MS);
  const won = await deps.db.transaction(async (tx) => {
    await tx.execute(ALERT_LOCK);
    const [w] = await tx
      .update(deskOutbox)
      .set({ alertedAt: now })
      .where(and(eq(deskOutbox.id, row.id), sql`not exists (select 1 from "desk_outbox" "a" where "a"."alerted_at" > ${since.toISOString()}::timestamptz)`))
      .returning({ id: deskOutbox.id });
    return !!w;
  });
  if (won) await notifyAdmin(deps, adminDeskUnauthorized());
}

/**
 * One delivery attempt for `row`: claims it (attempts + 1, leased), posts it, records the outcome. A status row waits
 * for its report row (held), and gives up without a call when the report row gave up. Errors from the database
 * propagate; the desk call itself never throws. Give-ups go into `gaveUp` when given (one mail per run), else are
 * mailed at once.
 */
export async function sendOne(deps: DeskDeps, row: OutboxRow, gaveUp?: DeskGaveUp[]): Promise<SendOutcome> {
  const cfg = deskConfig();
  if (!cfg) {
    await deps.db.update(deskOutbox).set({ lastError: 'not_configured' }).where(open(row.id));
    return 'not_configured';
  }
  if (row.kind === 'status') {
    const [rep] = await deps.db.select().from(deskOutbox).where(and(eq(deskOutbox.reportId, row.reportId), eq(deskOutbox.kind, 'report')));
    if (rep?.gaveUpAt) {
      const [done] = await deps.db.update(deskOutbox).set({ gaveUpAt: clockOf(deps), lastError: 'report_gave_up' }).where(open(row.id)).returning({ id: deskOutbox.id });
      return done ? 'gave_up' : 'busy';
    }
    if (rep && !rep.sentAt) return 'held';
  }
  const now = clockOf(deps);
  const [claimed] = await deps.db
    .update(deskOutbox)
    .set({
      attempts: row.attempts + 1,
      nextAttemptAt: new Date(now.getTime() + LEASE_MS),
      firstAttemptAt: sql`coalesce(${deskOutbox.firstAttemptAt}, ${now.toISOString()}::timestamptz)`,
    })
    .where(and(open(row.id), eq(deskOutbox.attempts, row.attempts), lte(deskOutbox.nextAttemptAt, now)))
    .returning();
  if (!claimed) return 'busy';

  const answer = await post(deps, cfg, claimed);
  const after = clockOf(deps);
  const mine = and(open(claimed.id), eq(deskOutbox.attempts, claimed.attempts));
  if (answer.kind === 'ok') {
    await deps.db.update(deskOutbox).set({ sentAt: after, lastError: null }).where(mine);
    return 'sent';
  }
  if (answer.kind === 'permanent') {
    await giveUp(deps, claimed, answer.code, gaveUp);
    return 'gave_up';
  }
  // Counted from the first real try (rows queued while intake was not configured get their full 3 days).
  const firstTry = claimed.firstAttemptAt ?? now;
  if (after.getTime() - firstTry.getTime() >= GIVE_UP_MS && claimed.attempts >= GIVE_UP_ATTEMPTS) {
    await giveUp(deps, claimed, answer.code, gaveUp);
    return 'gave_up';
  }
  const waitMs = answer.kind === 'retry' && answer.waitMs !== undefined ? answer.waitMs : BACKOFF_MIN[Math.min(claimed.attempts, BACKOFF_MIN.length) - 1] * 60_000;
  await deps.db
    .update(deskOutbox)
    .set({ nextAttemptAt: new Date(after.getTime() + waitMs), lastError: answer.code })
    .where(mine);
  if (answer.kind === 'unauthorized') await alertUnauthorized(deps, claimed);
  return answer.kind === 'retry' && answer.rateLimited ? 'rate_limited' : 'retry';
}

/**
 * Tries to deliver freshly queued rows now, for at most the timeout plus a second, and never fails or delays the
 * caller beyond that: every error is logged by class only and the rows stay for the cron.
 */
export async function deliverNow(deps: DeskDeps, rows: (OutboxRow | undefined)[]): Promise<void> {
  const work = (async () => {
    const gaveUp: DeskGaveUp[] = [];
    for (const r of rows) if (r) await sendOne(deps, r, gaveUp);
    await mailGaveUp(deps, gaveUp);
  })().catch((e: unknown) => logFailure('Desk delivery failed; left for the cron', e));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cap = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, (deps.desk?.timeoutMs ?? DESK_TIMEOUT_MS) + 1000);
  });
  try {
    await Promise.race([work, cap]);
  } finally {
    clearTimeout(timer);
  }
}

const pendingWhere = and(isNull(deskOutbox.sentAt), isNull(deskOutbox.gaveUpAt));

async function countPending(deps: Pick<Deps, 'db'>): Promise<number> {
  const [{ n }] = await deps.db.select({ n: count() }).from(deskOutbox).where(pendingWhere);
  return n;
}

// A status row is due only once its report row is no longer waiting (sent, or given up).
const reportSettled = sql`(${deskOutbox.kind} = 'report' or not exists (select 1 from "desk_outbox" "r" where "r"."report_id" = "desk_outbox"."report_id" and "r"."kind" = 'report' and "r"."sent_at" is null and "r"."gave_up_at" is null))`;

/**
 * The cron's pass over due rows, oldest due first, one at a time (a report delivered in this run frees its status
 * row in the same run). Stops at maxRows, the time budget, a 429, or three retries in a row. Without configuration it
 * makes no call and changes nothing. At most one give-up mail per run, listing the reports.
 */
export async function drainOutbox(deps: DeskDeps, opts: DrainOptions = {}): Promise<DeskSummary> {
  const out: DeskSummary = { sent: 0, retried: 0, gaveUp: 0, pending: 0, notConfigured: false };
  if (!deskConfig()) return { ...out, pending: await countPending(deps), notConfigured: true };
  const d: DeskDeps = { ...deps, desk: { ...deps.desk, ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}), ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}) } };
  const inTime = timeLeft(opts, DRAIN_BUDGET_MS);
  const maxRows = opts.maxRows ?? DRAIN_MAX_ROWS;
  const tried: number[] = [];
  let streak = 0;
  const gaveUp: DeskGaveUp[] = [];
  while (tried.length < maxRows && inTime()) {
    const [row] = await d.db
      .select()
      .from(deskOutbox)
      .where(and(pendingWhere, lte(deskOutbox.nextAttemptAt, clockOf(d)), tried.length ? notInArray(deskOutbox.id, tried) : undefined, reportSettled))
      .orderBy(asc(deskOutbox.nextAttemptAt), asc(deskOutbox.id))
      .limit(1);
    if (!row) break;
    tried.push(row.id);
    const r = await sendOne(d, row, gaveUp);
    if (r === 'sent') out.sent++;
    else if (r === 'gave_up') out.gaveUp++;
    else if (r === 'retry' || r === 'rate_limited') out.retried++;
    streak = r === 'retry' || r === 'rate_limited' ? streak + 1 : 0;
    if (r === 'rate_limited' || streak >= MAX_RETRY_STREAK) break;
  }
  await mailGaveUp(d, gaveUp);
  out.pending = await countPending(d);
  return out;
}

const iso = (v: unknown): string | null => (v === null || v === undefined ? null : new Date(v as string | Date).toISOString());

/** A give-up older than this no longer counts as needing attention (its admin mail went out when it happened). */
const GAVE_UP_ATTENTION_DAYS = 7;

/**
 * For Admin: is intake configured, what's waiting, what gave up, when the last delivery went out.
 * `gaveUp` counts only give-ups that still need attention: after the last successful delivery (a later success shows
 * the path works again) and within the last 7 days (so a quiet desk with no later delivery doesn't flag one forever).
 * Both apply, so it is always the fewer of the two. Each give-up was already mailed to the admin with its report ids.
 * A status row that gave up only because its report gave up ('report_gave_up') is not counted: the report is.
 */
export async function deskStatus(deps: Pick<Deps, 'db' | 'now'>, now: Date = clockOf(deps)): Promise<DeskStatus> {
  const [p] = await deps.db.select({ n: count(), oldest: min(deskOutbox.createdAt) }).from(deskOutbox).where(pendingWhere);
  const [s] = await deps.db.select({ last: max(deskOutbox.sentAt) }).from(deskOutbox);
  const lastSent = s.last ? new Date(s.last as string | Date) : null;
  const [g] = await deps.db
    .select({ n: count() })
    .from(deskOutbox)
    .where(
      and(
        gte(deskOutbox.gaveUpAt, new Date(now.getTime() - GAVE_UP_ATTENTION_DAYS * DAY_MS)),
        lastSent ? gt(deskOutbox.gaveUpAt, lastSent) : undefined,
        sql`${deskOutbox.lastError} is distinct from 'report_gave_up'`,
      ),
    );
  const [e] = await deps.db
    .select({ code: deskOutbox.lastError })
    .from(deskOutbox)
    .where(and(pendingWhere, isNotNull(deskOutbox.lastError)))
    .orderBy(asc(deskOutbox.createdAt), asc(deskOutbox.id))
    .limit(1);
  return { configured: deskConfig() !== null, pending: p.n, oldestPendingAt: iso(p.oldest), gaveUp: g.n, lastSentAt: iso(s.last), lastError: e?.code ?? null };
}
