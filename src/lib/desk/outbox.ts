import { and, asc, count, eq, gt, gte, isNotNull, isNull, lte, max, min, notInArray, sql } from 'drizzle-orm';
import { abuseReports, deskOutbox } from '@/db/schema';
import type { Tx } from '@/lib/admin/common';
import { clockOf, DAY_MS, logFailure, timeLeft, type TimeBudget } from '@/lib/cron/common';
import { notifyAdmin } from '@/lib/mail/notify';
import { adminDeskGaveUp, adminDeskUnauthorized, type DeskGaveUp } from '@/lib/mail/templates';
import { dashOrigin, dashUrl } from '@/lib/origins';
import type { Deps } from '@/lib/pods/service';
import { signBody } from './sign';

export const DESK_TIMEOUT_MS = 5000;
const LEASE_MS = 120_000;
const BACKOFF_MIN = [1, 5, 15, 60];
export const GIVE_UP_MS = 3 * DAY_MS;
const GIVE_UP_ATTEMPTS = 3;
const PROD_DASH_ORIGIN = 'https://dash.podu.dev';
const ALERT_LOCK = sql`select pg_advisory_xact_lock(hashtext('desk_outbox:401_alert'))`;
const ALERT_EVERY_MS = DAY_MS;
const DEFAULT_RETRY_AFTER_S = 60;
const MAX_RETRY_AFTER_S = 3600;
export const DRAIN_BUDGET_MS = 10_000;
export const DRAIN_MAX_ROWS = 25;
const MAX_RETRY_STREAK = 3;
const NOTE_MAX = 2000;

export type DeskConfig = { url: string; secret: string };
export type OutboxRow = typeof deskOutbox.$inferSelect;
type ReportRow = typeof abuseReports.$inferSelect;
type DeskDeps = Pick<Deps, 'db' | 'now' | 'mailer' | 'desk'>;
export type Decision = 'taken_down' | 'dismissed';
export type SendOutcome = 'sent' | 'retry' | 'rate_limited' | 'gave_up' | 'held' | 'busy' | 'not_configured';
export type DeskSummary = { sent: number; retried: number; gaveUp: number; pending: number; notConfigured: boolean };
export type DeskStatus = { configured: boolean; pending: number; oldestPendingAt: string | null; gaveUp: number; lastSentAt: string | null; lastError: string | null };
export type DrainOptions = TimeBudget & { maxRows?: number; fetchImpl?: typeof fetch; timeoutMs?: number };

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

function wireBody(row: OutboxRow): Record<string, unknown> {
  if (row.kind === 'report') return { ...row.body, adminUrl: dashUrl(`/admin/reports/${row.reportId}`) };
  return { ...row.body, reportId: String(row.reportId) };
}

export async function queueReport(tx: Tx, report: ReportRow, queuedAt: Date = report.createdAt): Promise<OutboxRow | undefined> {
  const [row] = await tx
    .insert(deskOutbox)
    .values({ reportId: report.id, kind: 'report', body: reportBody(report), nextAttemptAt: queuedAt, createdAt: queuedAt })
    .onConflictDoNothing({ target: [deskOutbox.reportId, deskOutbox.kind] })
    .returning();
  return row;
}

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

async function post(deps: DeskDeps, cfg: DeskConfig, row: OutboxRow): Promise<Answer> {
  const url = row.kind === 'report' ? cfg.url : `${cfg.url}/${encodeURIComponent(String(row.reportId))}/status`;
  const body = JSON.stringify(wireBody(row));
  const ts = Math.floor(clockOf(deps).getTime() / 1000);
  const fetchImpl = deps.desk?.fetchImpl ?? fetch;
  const ctrl = new AbortController();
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

const reportSettled = sql`(${deskOutbox.kind} = 'report' or not exists (select 1 from "desk_outbox" "r" where "r"."report_id" = "desk_outbox"."report_id" and "r"."kind" = 'report' and "r"."sent_at" is null and "r"."gave_up_at" is null))`;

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

const GAVE_UP_ATTENTION_DAYS = 7;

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
