import { and, inArray, lte, sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { auditLog, transparencyCounts as countsTable } from '@/db/schema';

/** A transaction on the app database. */
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** The two audit actions that are counted publicly. */
export type CountedAction = 'takedown' | 'release';
const ACTIONS: readonly CountedAction[] = ['takedown', 'release'];
const isCounted = (a: string): a is CountedAction => (ACTIONS as readonly string[]).includes(a);

/**
 * month (YYYY-MM, UTC) → action → reason code → count. Months newest first; actions and reasons in alphabetical order.
 * Counts only: no names, logins or free text.
 */
export type MonthCounts = Record<string, Partial<Record<CountedAction, Record<string, number>>>>;

/**
 * The reason codes the app writes (takedowns: report, admin, ban, safe_browsing; releases: dangling, inactive,
 * unpointed, admin). Anything else, which could be free text naming someone, counts as 'other'.
 */
const REASONS: ReadonlySet<string> = new Set(['report', 'admin', 'ban', 'safe_browsing', 'dangling', 'inactive', 'unpointed']);

const reasonOf = (v: unknown, fallback: string): string => {
  if (v === undefined || v === null) return fallback;
  return typeof v === 'string' && REASONS.has(v) ? v : 'other';
};
const reasonField = (v: unknown): unknown => (typeof v === 'object' && v !== null ? (v as { reason?: unknown }).reason : undefined);

/**
 * The public reason code of one takedown or release audit row. A takedown's reason is `after.reason` (missing: a
 * takedown from a report, 'report'); a release's reason is `before.reason` (missing: 'other').
 */
export function reasonCode(action: CountedAction, row: { before: unknown; after: unknown }): string {
  return action === 'takedown' ? reasonOf(reasonField(row.after), 'report') : reasonOf(reasonField(row.before), 'other');
}

/** An audit row as it is counted: its action, the before/after values that hold the reason, and its time. */
export type CountableRow = { action: string; before: unknown; after: unknown; at: Date };

const monthOf = (d: Date) => d.toISOString().slice(0, 7);
const keyOf = (month: string, action: CountedAction, reason: string) => `${month}|${action}|${reason}`;

/** Counts per (month, action, reason) of the takedown and release rows among `rows`; other actions are skipped. */
function tally(rows: CountableRow[]): Map<string, { month: string; action: CountedAction; reason: string; count: number }> {
  const out = new Map<string, { month: string; action: CountedAction; reason: string; count: number }>();
  for (const r of rows) {
    if (!isCounted(r.action)) continue;
    const month = monthOf(r.at);
    const reason = reasonCode(r.action, r);
    const key = keyOf(month, r.action, reason);
    const hit = out.get(key);
    if (hit) hit.count++;
    else out.set(key, { month, action: r.action, reason, count: 1 });
  }
  return out;
}

/**
 * Adds the takedown and release rows among `rows` to transparency_counts (count = count + new). Runs inside the
 * caller's transaction, which also deletes those rows from the audit log, so each event is counted exactly once.
 */
export async function foldIntoCounts(tx: Tx, rows: CountableRow[]): Promise<void> {
  const values = [...tally(rows).values()];
  if (values.length === 0) return;
  await tx
    .insert(countsTable)
    .values(values)
    .onConflictDoUpdate({
      target: [countsTable.month, countsTable.action, countsTable.reason],
      set: { count: sql`${countsTable.count} + excluded.count` },
    });
}

const byKey = <T>(o: Record<string, T>, desc = false): [string, T][] =>
  Object.entries(o).sort(([a], [b]) => (desc ? b.localeCompare(a) : a.localeCompare(b)));

/**
 * The public totals: stored counts plus the takedown and release rows still in the audit log (up to `now`). Months
 * newest first; actions and reasons in alphabetical order, so the same data always gives the same JSON.
 */
export async function transparencyCounts(db: Db, now: Date): Promise<MonthCounts> {
  // Both reads see one snapshot: a prune committing in between would otherwise drop or double a batch of events.
  const { stored, live } = await db.transaction(
    async (tx) => ({
      stored: await tx.select().from(countsTable),
      // Only the two reason fields are read, never the rest of the before/after values.
      live: await tx
        .select({
          action: auditLog.action,
          beforeReason: sql<unknown>`${auditLog.before} -> 'reason'`,
          afterReason: sql<unknown>`${auditLog.after} -> 'reason'`,
          at: auditLog.createdAt,
        })
        .from(auditLog)
        .where(and(inArray(auditLog.action, [...ACTIONS]), lte(auditLog.createdAt, now))),
    }),
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );

  const all: Record<string, Partial<Record<CountedAction, Record<string, number>>>> = {};
  const add = (month: string, action: CountedAction, reason: string, n: number) => {
    const reasons = ((all[month] ??= {})[action] ??= {});
    reasons[reason] = (reasons[reason] ?? 0) + n;
  };
  for (const s of stored) add(s.month, s.action, s.reason, s.count);
  const rows = live.map((r) => ({ action: r.action, before: { reason: r.beforeReason }, after: { reason: r.afterReason }, at: r.at }));
  for (const t of tally(rows).values()) add(t.month, t.action, t.reason, t.count);

  return Object.fromEntries(
    byKey(all, true).map(([month, actions]) => [
      month,
      Object.fromEntries(byKey(actions).map(([action, reasons]) => [action, Object.fromEntries(byKey(reasons!))])),
    ]),
  );
}
