import { desc, gte, sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { auditLog, users } from '@/db/schema';
import { agoText } from '@/app/(dash)/pods/pod-summary';
import type { MailStatus } from '@/lib/mail/connection';
import { podState, type PodStateKey } from '@/lib/pods/lifecycle';
import { PERMANENT_DNS_ERROR } from '@/lib/pods/constants';
import type { Deps } from '@/lib/pods/service';
import { DAY_MS } from '@/lib/cron/common';
import { loadHealth, readOrNull, type Health } from './health';

/**
 * Admin Overview: what needs the owner first, then counts and health. The
 * derivation (needsYou) is pure and takes the clock, so every threshold is tested with a fake one.
 */

export type Pending = { open: number; oldestAt: string | null };
export type PendingCounts = { reports: Pending; ns: Pending; mx: Pending; names: Pending };
export type NeedsTone = 'bad' | 'warn';
export type NeedsItem = { key: string; tone: NeedsTone; title: string; detail?: string; href?: string; linkLabel?: string };
export type NeedsInput = PendingCounts & { podsNeedingAttention: number; health: Health };

const plural = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);
const isAre = (n: number) => (n === 1 ? 'is' : 'are');
const oldest = (p: Pending, now: Date) => (p.oldestAt ? `The oldest came in ${agoText(p.oldestAt, now)}.` : undefined);

/** The line Admin shows when mail needs attention, or null when it is fine (or not set up on this deployment). */
export function mailProblem(status: MailStatus | null): string | null {
  if (!status) return null;
  if (status.state === 'connected') return status.failing ? `Mail is connected, but the last send failed${status.lastErrorCode ? ` (${status.lastErrorCode})` : ''}.` : null;
  if (status.state === 'needs_reconnect') return 'Mail needs a reconnect: no mail is being sent.';
  if (status.state === 'off_key') return 'Mail is off: MAIL_TOKEN_KEY is missing or invalid.';
  if (status.state === 'not_connected') return 'Mail is not connected: no mail is being sent.';
  return null;
}

/** Where a system problem without a page of its own sends the admin. */
export const SYSTEM_HREF = '/admin/system';

/**
 * The system part of the queue: database, DNS provider, desk intake, mail, backup and each cron job. Overview lists these under
 * Needs you and System lists them at the top. Each has a button: its own page where there is one, otherwise System.
 */
export function systemProblems(h: Health, now: Date): NeedsItem[] {
  const out: NeedsItem[] = [];
  if (!h.db.ok) out.push({ key: 'db', tone: 'bad', title: 'The database is not answering.' });
  if (h.dns.provider === 'invalid') out.push({ key: 'dns-provider', tone: 'bad', title: 'DNS_PROVIDER is not valid: no DNS changes can be made.' });
  if (h.desk === null) out.push({ key: 'desk-read', tone: 'warn', title: 'Podu Desk delivery state is not readable.' });
  else {
    if (h.desk.gaveUp > 0)
      out.push({
        key: 'desk-gave-up',
        tone: 'bad',
        title: `${plural(h.desk.gaveUp, 'delivery', 'deliveries')} to Podu Desk ${h.desk.gaveUp === 1 ? 'was' : 'were'} given up.`,
        detail: 'Handle those reports here; the desk never got them.',
        href: '/admin/reports?status=all',
        linkLabel: 'See reports',
      });
    if (!h.desk.configured)
      out.push({
        key: 'desk-config',
        tone: 'warn',
        title: 'Desk intake not configured.',
        detail: h.desk.pending > 0 ? `${plural(h.desk.pending, 'delivery is', 'deliveries are')} waiting. Set PODU_DESK_INTAKE_URL and PODU_DESK_INTAKE_SECRET.` : 'Set PODU_DESK_INTAKE_URL and PODU_DESK_INTAKE_SECRET.',
      });
  }
  const mail = mailProblem(h.mail);
  if (mail) out.push({ key: 'mail', tone: 'bad', title: mail, href: '/admin/mail', linkLabel: 'Open Email' });
  if (h.backup?.stale)
    out.push({
      key: 'backup',
      tone: 'bad',
      title: 'The backup is out of date.',
      detail: h.backup.latestCopy ? `The latest copy is from ${h.backup.latestCopy}.` : 'No recent complete copy is known.',
    });
  if (h.cron === null) out.push({ key: 'cron-read', tone: 'warn', title: 'Cron job runs are not readable.' });
  // Jobs that never ran are one line, not one per job: a new deployment would otherwise fill the list with them.
  const never = (h.cron ?? []).filter((j) => j.state === 'never');
  if (never.length > 1)
    out.push({
      key: 'cron-never',
      tone: 'warn',
      title: `${never.length} scheduled jobs have never run.`,
      detail: never.map((j) => j.label).join(', ') + '.',
    });
  for (const j of h.cron ?? []) {
    if (j.state === 'ok' || (j.state === 'never' && never.length > 1)) continue;
    const title =
      j.state === 'failed'
        ? `${j.label} failed${j.lastError ? ` (${j.lastError})` : ''}.`
        : j.state === 'stale'
          ? `${j.label} hasn't run for a while.`
          : `${j.label} has never run.`;
    const when = j.state === 'failed' ? j.lastErrorAt : j.lastOkAt;
    out.push({
      key: `cron-${j.job}`,
      tone: j.state === 'failed' ? 'bad' : 'warn',
      title,
      detail: `${j.every}.${when ? ` Last ${j.state === 'failed' ? 'error' : 'good run'} ${agoText(when, now)}.` : ''}`,
      ...(j.href ? { href: j.href, linkLabel: 'Details' } : {}),
    });
  }
  return out.map((i) => (i.href ? i : { ...i, href: SYSTEM_HREF, linkLabel: 'Open System' }));
}

/** Everything that needs the owner, most urgent kinds first: reports, requests, pods, then the system. */
export function needsYou(input: NeedsInput, now: Date): NeedsItem[] {
  const out: NeedsItem[] = [];
  const r = input.reports;
  if (r.open > 0)
    out.push({ key: 'reports', tone: 'bad', title: `${plural(r.open, 'abuse report', 'abuse reports')} ${isAre(r.open)} open.`, detail: oldest(r, now), href: '/admin/reports', linkLabel: 'Review reports' });
  const reqs: [keyof PendingCounts, string, string, string][] = [
    ['mx', 'email (MX) request', 'email (MX) requests', 'mx'],
    ['ns', 'nameserver (NS) request', 'nameserver (NS) requests', 'ns'],
    ['names', 'reserved name request', 'reserved name requests', 'name'],
  ];
  for (const [k, one, many, type] of reqs) {
    const p = input[k];
    if (p.open > 0) out.push({ key: k, tone: 'warn', title: `${plural(p.open, one, many)} ${isAre(p.open)} waiting.`, detail: oldest(p, now), href: `/admin/queue?type=${type}`, linkLabel: 'Open the queue' });
  }
  if (input.podsNeedingAttention > 0)
    out.push({
      key: 'pods',
      tone: 'warn',
      title: `${plural(input.podsNeedingAttention, 'pod needs', 'pods need')} attention.`,
      detail: 'The DNS provider refused their records for good.',
      href: '/admin/dns',
      linkLabel: 'See DNS problems',
    });
  return [...out, ...systemProblems(input.health, now)];
}

// ---------- loaders ----------

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => (Array.isArray(r) ? r : ((r as { rows?: Row[] }).rows ?? []));
const int = (v: unknown) => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n >= 0 ? n : 0;
};
const isoOf = (v: unknown): string | null => (v === null || v === undefined ? null : new Date(v as string | Date).toISOString());
const pending = (row: Row | undefined, k: string): Pending => ({ open: int(row?.[`${k}_n`]), oldestAt: isoOf(row?.[`${k}_at`]) });

/** Open reports and open NS, MX and name requests, each with its oldest, in one round trip. */
export async function pendingCounts(db: Db): Promise<PendingCounts> {
  const one = (table: string, k: string) =>
    sql.raw(`(select count(*) from ${table} where status = 'open')::int as ${k}_n, (select min(created_at) from ${table} where status = 'open') as ${k}_at`);
  const [row] = rowsOf(await db.execute(sql`select ${one('abuse_reports', 'reports')}, ${one('ns_requests', 'ns')}, ${one('mx_requests', 'mx')}, ${one('name_requests', 'names')}`));
  return { reports: pending(row, 'reports'), ns: pending(row, 'ns'), mx: pending(row, 'mx'), names: pending(row, 'names') };
}

export const STATE_ORDER: readonly PodStateKey[] = ['live', 'setting-up', 'reserved', 'needs-attention', 'not-reaching', 'suspended', 'deleting'];
export type StateCount = { key: PodStateKey; label: string; count: number };

/**
 * Pods by lifecycle state (src/lib/pods/lifecycle.ts). The database groups by what podState reads (status, a
 * permanent DNS error, a failed reach); podState names each group, so the rules live in one place.
 */
export async function podStateCounts(db: Db, now: Date): Promise<{ total: number; states: StateCount[] }> {
  const res = await db.execute(sql`
    select status,
      coalesce(dns_error like ${PERMANENT_DNS_ERROR + '%'}, false) as permanent,
      coalesce((last_scan->>'reaches') = 'false', false) as unreachable,
      count(*)::int as n
    from pods group by 1, 2, 3`);
  const counts = new Map<PodStateKey, number>();
  let total = 0;
  for (const r of rowsOf(res)) {
    const st = podState(
      {
        status: String(r.status),
        dnsError: r.permanent === true ? PERMANENT_DNS_ERROR : null,
        lastScan: r.unreachable === true ? { at: '', safe_browsing: false, resolves: true, reaches: false } : null,
        reservedUntil: null,
      },
      now,
    );
    counts.set(st.key, (counts.get(st.key) ?? 0) + int(r.n));
    total += int(r.n);
  }
  return { total, states: STATE_ORDER.map((key) => ({ key, label: LABELS[key], count: counts.get(key) ?? 0 })) };
}

/** Short labels for the counts (podState's reserved label carries "· not pointed yet", too long for a count). */
const LABELS: Record<PodStateKey, string> = {
  live: 'Live',
  'setting-up': 'Setting up',
  reserved: 'Reserved',
  'needs-attention': 'Needs attention',
  'not-reaching': 'Not reaching site',
  suspended: 'Taken down',
  deleting: 'Releasing',
};

/** All users, and those who signed in during the last 7 days. */
export async function userCounts(db: Db, now: Date): Promise<{ total: number; activeWeek: number }> {
  const since = new Date(now.getTime() - 7 * DAY_MS);
  const [row] = await db
    .select({ total: sql<number>`count(*)::int`, active: sql<number>`(count(*) filter (where ${gte(users.lastLoginAt, since)}))::int` })
    .from(users);
  return { total: int(row?.total), activeWeek: int(row?.active) };
}

export type RecentItem = { id: number; at: string; actor: string; action: string; podName: string | null };

/** The latest audit rows, for "Recent activity" (actor, action word and pod only; never before/after). */
export async function recentActivity(db: Db, limit = 5): Promise<RecentItem[]> {
  const rows = await db
    .select({ id: auditLog.id, at: auditLog.createdAt, actor: auditLog.actor, action: auditLog.action, podName: auditLog.podName })
    .from(auditLog)
    .orderBy(desc(auditLog.id))
    .limit(limit);
  return rows.map((r) => ({ ...r, at: r.at.toISOString() }));
}

export type Overview = {
  pending: PendingCounts | null;
  pods: { total: number; states: StateCount[] } | null;
  users: { total: number; activeWeek: number } | null;
  health: Health;
  recent: RecentItem[] | null;
  waiting: WaitingItem[] | null;
  needs: NeedsItem[];
};

const EMPTY: Pending = { open: 0, oldestAt: null };

/**
 * Everything Overview shows: open counts, pod and user totals, the health facts its system problems need, the oldest
 * open requests and the latest activity. Each read stands alone: one that fails shows as not readable, the rest still draw.
 */
export async function loadOverview(deps: Pick<Deps, 'db'>, now: Date): Promise<Overview> {
  const [pend, podCounts, userCount, health, recent, waiting] = await Promise.all([
    readOrNull('pending counts', () => pendingCounts(deps.db)),
    readOrNull('pod counts', () => podStateCounts(deps.db, now)),
    readOrNull('user counts', () => userCounts(deps.db, now)),
    loadHealth(deps, now),
    readOrNull('recent activity', () => recentActivity(deps.db)),
    readOrNull('waiting requests', () => waitingForReview(deps.db)),
  ]);
  const podsNeedingAttention = podCounts?.states.find((s) => s.key === 'needs-attention')?.count ?? 0;
  const p = pend ?? { reports: EMPTY, ns: EMPTY, mx: EMPTY, names: EMPTY };
  const needs = needsYou({ ...p, podsNeedingAttention, health }, now);
  if (!pend) needs.unshift({ key: 'pending-read', tone: 'warn', title: 'Open reports and requests are not readable.' });
  return { pending: pend, pods: podCounts, users: userCount, health, recent, waiting, needs };
}

export type WaitingItem = { kind: 'ns' | 'mx' | 'name'; id: number; name: string; provider: string | null; createdAt: string };

/**
 * The oldest open requests of every kind, for Overview's "Waiting for review" (no DNS lookups: the queue page does
 * those). Name, kind, MX provider and age only.
 */
export async function waitingForReview(db: Db, limit = 5): Promise<WaitingItem[]> {
  const res = await db.execute(sql`
    select * from (
      select 'ns' as kind, r.id, p.name, null::text as provider, r.created_at from ns_requests r join pods p on p.id = r.pod_id where r.status = 'open'
      union all
      select 'mx', r.id, p.name, r.provider, r.created_at from mx_requests r join pods p on p.id = r.pod_id where r.status = 'open'
      union all
      select 'name', r.id, r.name, null, r.created_at from name_requests r where r.status = 'open'
    ) q order by created_at asc, kind asc, id asc limit ${limit}`);
  return rowsOf(res).map((r) => ({
    kind: r.kind === 'mx' ? 'mx' : r.kind === 'ns' ? 'ns' : 'name',
    id: int(r.id),
    name: String(r.name),
    provider: typeof r.provider === 'string' ? r.provider : null,
    createdAt: isoOf(r.created_at) ?? '',
  }));
}
