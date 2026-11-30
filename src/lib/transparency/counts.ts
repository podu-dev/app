import { and, inArray, lte, sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { auditLog, transparencyCounts as countsTable } from '@/db/schema';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export type CountedAction = 'takedown' | 'release';
const ACTIONS: readonly CountedAction[] = ['takedown', 'release'];
const isCounted = (a: string): a is CountedAction => (ACTIONS as readonly string[]).includes(a);

export type MonthCounts = Record<string, Partial<Record<CountedAction, Record<string, number>>>>;

const REASONS: ReadonlySet<string> = new Set(['report', 'admin', 'ban', 'safe_browsing', 'dangling', 'inactive', 'unpointed']);

const reasonOf = (v: unknown, fallback: string): string => {
  if (v === undefined || v === null) return fallback;
  return typeof v === 'string' && REASONS.has(v) ? v : 'other';
};
const reasonField = (v: unknown): unknown => (typeof v === 'object' && v !== null ? (v as { reason?: unknown }).reason : undefined);

export function reasonCode(action: CountedAction, row: { before: unknown; after: unknown }): string {
  return action === 'takedown' ? reasonOf(reasonField(row.after), 'report') : reasonOf(reasonField(row.before), 'other');
}

export type CountableRow = { action: string; before: unknown; after: unknown; at: Date };

const monthOf = (d: Date) => d.toISOString().slice(0, 7);
const keyOf = (month: string, action: CountedAction, reason: string) => `${month}|${action}|${reason}`;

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

export async function transparencyCounts(db: Db, now: Date): Promise<MonthCounts> {
  const { stored, live } = await db.transaction(
    async (tx) => ({
      stored: await tx.select().from(countsTable),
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
