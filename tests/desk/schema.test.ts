import { beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import type { Db } from '@/db/client';
import { cronRuns, deskOutbox, users } from '@/db/schema';

let db: Db;
beforeAll(async () => {
  db = await createTestDb();
});
const rowsOf = <T>(r: unknown) => (r as { rows: T[] }).rows;

describe('migration 0009: desk_outbox, cron_runs, users.notify_health', () => {
  it('desk_outbox: defaults, kind check, one row per report and kind, no foreign key to reports', async () => {
    const [r] = await db.insert(deskOutbox).values({ reportId: 999_999, kind: 'report', body: { a: 1 } }).returning();
    expect(r).toMatchObject({ attempts: 0, sentAt: null, gaveUpAt: null, lastError: null, alertedAt: null, body: { a: 1 } });
    expect(r.nextAttemptAt).toBeInstanceOf(Date);
    await expect(db.insert(deskOutbox).values({ reportId: 999_999, kind: 'report', body: {} })).rejects.toThrow();
    await expect(db.insert(deskOutbox).values({ reportId: 999_999, kind: 'other' as never, body: {} })).rejects.toThrow();
    await db.insert(deskOutbox).values({ reportId: 999_999, kind: 'status', body: {} });
    const fks = rowsOf<{ n: number }>(await db.execute(sql`select count(*)::int as n from information_schema.table_constraints where table_name = 'desk_outbox' and constraint_type = 'FOREIGN KEY'`));
    expect(fks[0].n).toBe(0);
    const idx = rowsOf<{ indexdef: string }>(await db.execute(sql`select indexdef from pg_indexes where indexname = 'desk_outbox_due_idx'`));
    expect(idx[0].indexdef).toMatch(/WHERE \(\(sent_at IS NULL\) AND \(gave_up_at IS NULL\)\)/);
  });

  it('cron_runs is keyed by job', async () => {
    await db.insert(cronRuns).values({ job: 'sync', lastSummary: { ok: true } });
    await expect(db.insert(cronRuns).values({ job: 'sync' })).rejects.toThrow();
  });

  it('users.notify_health defaults to true and is not null', async () => {
    const [u] = await db.insert(users).values({ id: 77_001, login: 'nh', ghCreatedAt: new Date('2020-01-01') }).returning();
    expect(u.notifyHealth).toBe(true);
    await expect(db.update(users).set({ notifyHealth: null as never })).rejects.toThrow();
  });
});
