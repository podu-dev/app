import { and, eq, isNotNull, isNull, lt, not, notExists, or, sql, type SQL } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { abuseReports, adminSessions, admins, aiUsage, auditLog, deskOutbox, mxRequests, nameRequests, nsRequests, pods, rateLimits, users } from '@/db/schema';
import { AI_USAGE_MONTHS, KEEP_DAYS, RATE_LIMIT_HOURS, USER_IDLE_MONTHS } from '@/lib/retention';
import { staleAdminSessions } from '@/lib/admin/session';
import { foldIntoCounts } from '@/lib/transparency/counts';
import type { Deps } from '@/lib/pods/service';
import { clockOf, daysBefore, monthsBefore, timeLeft, type TimeBudget } from './common';

/** 5,000 rows per table per run. */
export const PRUNE_BATCH = 5000;
/** rate_limits grows fastest: it loops over batches for at most this long. */
const RATE_LIMIT_BUDGET_MS = 20_000;
const RATE_LIMIT_MAX_BATCHES = 50;
export { AI_USAGE_MONTHS, KEEP_DAYS, RATE_LIMIT_HOURS, USER_IDLE_MONTHS };

export type PruneOptions = TimeBudget & { batch?: number };
export type PruneCounts = {
  auditLog: number;
  rateLimits: number;
  abuseReports: number;
  nsRequests: number;
  mxRequests: number;
  nameRequests: number;
  deskOutbox: number;
  users: number;
  adminSessions: number;
  aiUsage: number;
};

const ts = (d: Date) => sql`${d.toISOString()}::timestamptz`;

/**
 * Retention (the table in src/lib/retention.ts), in bounded batches. Deletes only rows past their retention:
 * - audit_log after 30 days. There is no separate scan history: what a scan did (a takedown, a release) is an audit
 *   row, and pods.last_scan holds only the latest result, overwritten by the next scan. The takedown and release rows
 *   of each deleted batch are added to transparency_counts in the same transaction, so the public counts never change;
 * - rate_limits after 48 hours;
 * - closed abuse reports 30 days after closing, except an actioned report whose pod is still taken down (a pod with
 *   that name is suspended): it stays while the takedown lasts. Reports link to pods by name only;
 * - decided NS / MX / name requests 30 days after the decision;
 * - Podu Desk outbox rows 30 days after they were sent or given up; a sent report row stays while a decision row for
 *   the same report still waits (the decision is held until its report row is delivered);
 * - users with no pods, no open request and no ban, 12 months after their last sign-in (never a user in the admins
 *   table: only the owner removes an admin, by hand). Their linked sign-in accounts go with them (cascade).
 *   NS and email requests belong to pods (cascade), so a user with no pods has none; name requests are the open kind.
 * - admin sessions once they expired (12 hours) or went idle (2 hours); they no longer open Admin anyway. Admins rows
 *   are never touched.
 * - the monthly AI page check spend (ai_usage) after 13 months: counts and money only.
 * Takedown and ban state lives on the pod and user rows and is never pruned here: a suspended pod is not touched, and
 * a banned user is kept. Shared `_vercel` values expire after 14 days in expireSharedTxt (the sync cron), not here.
 */
export async function prune(deps: Pick<Deps, 'db' | 'now'>, opts: PruneOptions = {}): Promise<PruneCounts> {
  const { db } = deps;
  const batch = opts.batch ?? PRUNE_BATCH;
  const now = clockOf(deps);
  const keep = daysBefore(now, KEEP_DAYS);

  // One bounded batch, picked by ctid (rate_limits has a composite key; one helper serves every table).
  const deleteBatch = async (table: PgTable, where: SQL | undefined) =>
    (await db.delete(table).where(sql`ctid in (select ctid from ${table} where ${where} limit ${batch})`).returning({ one: sql<number>`1` })).length;

  // The audit batch and the fold of its takedown and release rows commit together or not at all: each event is counted
  // once, in the log or in transparency_counts.
  const deleteAuditBatch = () =>
    db.transaction(async (tx) => {
      const gone = await tx
        .delete(auditLog)
        .where(sql`ctid in (select ctid from ${auditLog} where ${lt(auditLog.createdAt, keep)} limit ${batch})`)
        .returning({ action: auditLog.action, before: auditLog.before, after: auditLog.after, at: auditLog.createdAt });
      await foldIntoCounts(tx, gone);
      return gone.length;
    });

  // Written out in full: inside the ctid subquery drizzle leaves single-table columns unqualified.
  const takedownInForce = sql`(${abuseReports.status} = 'actioned' and exists (select 1 from "pods" where "pods"."name" = "abuse_reports"."pod_name" and "pods"."status" = 'suspended'))`;

  // A pending decision row for the same report (raw names: see above).
  const statusWaiting = sql`("desk_outbox"."kind" = 'report' and exists (select 1 from "desk_outbox" "s" where "s"."report_id" = "desk_outbox"."report_id" and "s"."kind" = 'status' and "s"."sent_at" is null and "s"."gave_up_at" is null))`;

  const counts: PruneCounts = {
    auditLog: await deleteAuditBatch(),
    rateLimits: 0,
    abuseReports: await deleteBatch(abuseReports, and(isNotNull(abuseReports.resolvedAt), lt(abuseReports.resolvedAt, keep), not(takedownInForce))),
    nsRequests: await deleteBatch(nsRequests, and(isNotNull(nsRequests.decidedAt), lt(nsRequests.decidedAt, keep))),
    mxRequests: await deleteBatch(mxRequests, and(isNotNull(mxRequests.decidedAt), lt(mxRequests.decidedAt, keep))),
    nameRequests: await deleteBatch(nameRequests, and(isNotNull(nameRequests.decidedAt), lt(nameRequests.decidedAt, keep))),
    deskOutbox: await deleteBatch(deskOutbox, or(and(lt(deskOutbox.sentAt, keep), not(statusWaiting)), lt(deskOutbox.gaveUpAt, keep))),
    users: 0,
    adminSessions: await deleteBatch(adminSessions, staleAdminSessions(now)),
    // Month keys (YYYY-MM) sort as text in time order.
    aiUsage: await deleteBatch(aiUsage, lt(aiUsage.month, monthsBefore(now, AI_USAGE_MONTHS).toISOString().slice(0, 7))),
  };

  const inTime = timeLeft(opts, RATE_LIMIT_BUDGET_MS);
  const windowCutoff = new Date(now.getTime() - RATE_LIMIT_HOURS * 3_600_000);
  for (let i = 0; i < RATE_LIMIT_MAX_BATCHES; i++) {
    const gone = await deleteBatch(rateLimits, lt(rateLimits.windowStart, windowCutoff));
    counts.rateLimits += gone;
    if (gone < batch || !inTime()) break;
  }

  const stale = and(
    sql`coalesce(${users.lastLoginAt}, ${users.createdAt}) < ${ts(monthsBefore(now, USER_IDLE_MONTHS))}`,
    isNull(users.bannedAt),
    notExists(db.select({ one: sql`1` }).from(pods).where(eq(pods.userId, users.id))),
    notExists(db.select({ one: sql`1` }).from(nameRequests).where(and(eq(nameRequests.userId, users.id), eq(nameRequests.status, 'open')))),
    notExists(db.select({ one: sql`1` }).from(admins).where(eq(admins.userId, users.id))),
  );
  // Decided name requests go with the user (on delete cascade); audit rows age out on their own.
  counts.users = await deleteBatch(users, stale);
  return counts;
}
