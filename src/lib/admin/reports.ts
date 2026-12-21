import { and, asc, count, desc, eq, ne, sql, type SQL } from 'drizzle-orm';
import { abuseReports, deskOutbox, pods, users } from '@/db/schema';
import { podState, type PodState } from '@/lib/pods/lifecycle';
import type { Deps } from '@/lib/pods/service';
import type { AdminReport } from './moderation';

/**
 * Admin › Reports: the list with a status filter, sort and pages, and one report with its pod and its
 * Podu Desk delivery rows. Decisions go through the existing APIs (moderation.ts), which audit and queue the desk call.
 */

export const REPORT_STATUSES = ['open', 'actioned', 'dismissed', 'all'] as const;
export type ReportFilter = (typeof REPORT_STATUSES)[number];
export const REPORT_SORTS = ['received', 'pod'] as const;
export type ReportSort = (typeof REPORT_SORTS)[number];
export type SortDir = 'asc' | 'desc';
export const REPORTS_PAGE = 25;

export type ReportQuery = { status: ReportFilter; sort: ReportSort; dir: SortDir; page: number };

const pick = <T extends string>(v: string | undefined, all: readonly T[], fallback: T): T => (all.includes(v as T) ? (v as T) : fallback);

/** The list's query from the URL; anything unknown falls back to open reports, newest first, page 1. */
export function reportQuery(raw: { status?: string; sort?: string; dir?: string; page?: string }): ReportQuery {
  const page = /^[1-9][0-9]{0,5}$/.test(raw.page ?? '') ? Number(raw.page) : 1;
  return { status: pick(raw.status, REPORT_STATUSES, 'open'), sort: pick(raw.sort, REPORT_SORTS, 'received'), dir: pick(raw.dir, ['asc', 'desc'] as const, 'desc'), page };
}

const toReport = ({ r, podStatus, owner }: { r: typeof abuseReports.$inferSelect; podStatus: string | null; owner: string | null }): AdminReport => ({
  id: r.id,
  podName: r.podName,
  podStatus,
  owner,
  reason: r.reason,
  details: r.details,
  reporterEmail: r.reporterEmail,
  status: r.status,
  decidedBy: r.decidedBy,
  decisionNote: r.decisionNote,
  createdAt: r.createdAt.toISOString(),
  resolvedAt: r.resolvedAt ? r.resolvedAt.toISOString() : null,
});

export type ReportPage = { rows: AdminReport[]; total: number; page: number; pageSize: number; counts: Record<'open' | 'actioned' | 'dismissed', number> };

/** One page of reports, with the total for the filter and the count per status (for the tabs). */
export async function listReportsPage(deps: Pick<Deps, 'db'>, q: ReportQuery, pageSize = REPORTS_PAGE): Promise<ReportPage> {
  const where: SQL | undefined = q.status === 'all' ? undefined : eq(abuseReports.status, q.status);
  const dirFn = q.dir === 'asc' ? asc : desc;
  const order = q.sort === 'pod' ? [dirFn(abuseReports.podName), desc(abuseReports.createdAt)] : [dirFn(abuseReports.createdAt)];
  const [rows, byStatus] = await Promise.all([
    deps.db
      .select({ r: abuseReports, podStatus: pods.status, owner: users.login })
      .from(abuseReports)
      .leftJoin(pods, eq(pods.name, abuseReports.podName))
      .leftJoin(users, eq(users.id, pods.userId))
      .where(where)
      .orderBy(...order, dirFn(abuseReports.id))
      .limit(pageSize)
      .offset((q.page - 1) * pageSize),
    deps.db.select({ status: abuseReports.status, n: count() }).from(abuseReports).groupBy(abuseReports.status),
  ]);
  const counts = { open: 0, actioned: 0, dismissed: 0 };
  for (const b of byStatus) counts[b.status] = b.n;
  const total = q.status === 'all' ? counts.open + counts.actioned + counts.dismissed : counts[q.status];
  return { rows: rows.map(toReport), total, page: q.page, pageSize, counts };
}

/** sent: the desk has it. queued: waiting for its next try (lastError says why). gave_up: retries ended (admin alerted). */
export type DeskDelivery = 'sent' | 'queued' | 'gave_up';
export type DeskRow = {
  kind: 'report' | 'status';
  /** For a status row: the decision it carries. */
  decision: string | null;
  delivery: DeskDelivery;
  attempts: number;
  queuedAt: string;
  sentAt: string | null;
  gaveUpAt: string | null;
  nextAttemptAt: string | null;
  /** A short code only (http_503, timeout, not_configured). */
  lastError: string | null;
};

export function deskDelivery(row: { sentAt: Date | null; gaveUpAt: Date | null }): DeskDelivery {
  if (row.sentAt) return 'sent';
  return row.gaveUpAt ? 'gave_up' : 'queued';
}

export type ReportDetail = {
  report: AdminReport;
  pod: { name: string; status: string; state: PodState; owner: string; ownerBanned: boolean; host: string | null } | null;
  /** Other reports for the same pod name (any status). */
  others: { open: number; total: number };
  desk: DeskRow[];
};

/** One report with its pod (if a pod has that name now), the other reports for it and its desk rows. */
export async function getReportDetail(deps: Pick<Deps, 'db'>, id: number, now: Date): Promise<ReportDetail | null> {
  const [row] = await deps.db
    .select({ r: abuseReports, pod: pods, owner: users.login, bannedAt: users.bannedAt })
    .from(abuseReports)
    .leftJoin(pods, eq(pods.name, abuseReports.podName))
    .leftJoin(users, eq(users.id, pods.userId))
    .where(eq(abuseReports.id, id));
  if (!row) return null;
  const [others, desk] = await Promise.all([
    deps.db
      .select({ total: count(), open: sql<number>`(count(*) filter (where ${abuseReports.status} = 'open'))::int` })
      .from(abuseReports)
      .where(and(eq(abuseReports.podName, row.r.podName), ne(abuseReports.id, id))),
    deps.db.select().from(deskOutbox).where(eq(deskOutbox.reportId, id)).orderBy(asc(deskOutbox.kind), asc(deskOutbox.id)),
  ]);
  const p = row.pod;
  return {
    report: toReport({ r: row.r, podStatus: p?.status ?? null, owner: row.owner }),
    pod: p ? { name: p.name, status: p.status, state: podState(p, now), owner: row.owner ?? '', ownerBanned: row.bannedAt !== null, host: p.host } : null,
    others: { open: Number(others[0]?.open ?? 0), total: Number(others[0]?.total ?? 0) },
    desk: desk.map((d) => ({
      kind: d.kind,
      decision: d.kind === 'status' && typeof d.body.decision === 'string' ? d.body.decision : null,
      delivery: deskDelivery(d),
      attempts: d.attempts,
      queuedAt: d.createdAt.toISOString(),
      sentAt: d.sentAt?.toISOString() ?? null,
      gaveUpAt: d.gaveUpAt?.toISOString() ?? null,
      nextAttemptAt: d.sentAt || d.gaveUpAt ? null : d.nextAttemptAt.toISOString(),
      lastError: d.lastError,
    })),
  };
}
