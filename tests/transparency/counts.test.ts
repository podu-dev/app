import { beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { auditLog, transparencyCounts } from '@/db/schema';
import { prune } from '@/lib/cron/prune';
import { FakeDnsProvider } from '@/lib/dns/fake';
import type { Deps } from '@/lib/pods/service';
import { foldIntoCounts, reasonCode, transparencyCounts as readCounts } from '@/lib/transparency/counts';
import { createTestDb } from '../helpers/db';
import { daysAgo, NOW } from '../cron/helpers';

let db: Db;
let deps: Deps;
beforeEach(async () => {
  db = await createTestDb();
  deps = { db, dns: new FakeDnsProvider(), now: () => NOW };
});

type Row = typeof auditLog.$inferInsert;
const takedown = (createdAt: Date, after: unknown, podName = 'somepod'): Row => ({ actor: '@admin', action: 'takedown', podName, before: { host: 'x' }, after, createdAt });
const release = (createdAt: Date, before: unknown, podName = 'otherpod'): Row => ({ actor: 'system', action: 'release', podName, before, after: null, createdAt });

/** A mix across three months: old rows (past retention) and recent ones, every reason shape, plus unrelated actions. */
async function seed() {
  await db.insert(auditLog).values([
    takedown(daysAgo(70), { reason: 'report', note: 'phishing page', report: 4 }),
    takedown(daysAgo(70), { reason: 'report', note: 'another', report: 5 }),
    takedown(daysAgo(45), { reason: 'ban', note: 'banned' }),
    takedown(daysAgo(45), { reason: 'safe_browsing' }),
    takedown(daysAgo(40), { reason: 'free text naming someone' }),
    takedown(daysAgo(40), null),
    release(daysAgo(60), { reason: 'dangling', records: {} }),
    release(daysAgo(35), { reason: 'unpointed' }),
    release(daysAgo(35), null),
    takedown(daysAgo(5), { reason: 'admin', note: 'by name' }),
    release(daysAgo(3), { reason: 'inactive' }),
    release(daysAgo(2), { reason: 'admin', note: 'n' }),
    { actor: 'system', action: 'scan', podName: 'p', createdAt: daysAgo(50) },
    { actor: '@u', action: 'claim', podName: 'p', after: { reason: 'report' }, createdAt: daysAgo(2) },
    { actor: '@u', action: 'delete', podName: 'p', before: { reason: 'dangling' }, createdAt: daysAgo(80) },
  ]);
}

describe('reasonCode', () => {
  it('takedowns read after.reason: the codes the app writes, missing → report, anything else → other', () => {
    for (const code of ['report', 'admin', 'ban', 'safe_browsing']) expect(reasonCode('takedown', { before: null, after: { reason: code } })).toBe(code);
    expect(reasonCode('takedown', { before: null, after: null })).toBe('report');
    expect(reasonCode('takedown', { before: null, after: {} })).toBe('report');
    expect(reasonCode('takedown', { before: null, after: { reason: null } })).toBe('report');
    expect(reasonCode('takedown', { before: null, after: { reason: 'Bob sent spam' } })).toBe('other');
    expect(reasonCode('takedown', { before: null, after: { reason: 7 } })).toBe('other');
    expect(reasonCode('takedown', { before: { reason: 'ban' }, after: null })).toBe('report');
  });

  it('releases read before.reason: the codes the app writes, missing → other, anything else → other', () => {
    for (const code of ['dangling', 'inactive', 'unpointed', 'admin']) expect(reasonCode('release', { before: { reason: code }, after: null })).toBe(code);
    expect(reasonCode('release', { before: null, after: null })).toBe('other');
    expect(reasonCode('release', { before: { reason: 'whatever' }, after: null })).toBe('other');
    expect(reasonCode('release', { before: null, after: { reason: 'dangling' } })).toBe('other');
    expect(reasonCode('release', { before: 'text', after: null })).toBe('other');
  });
});

const EXPECTED = {
  '2027-02': { release: { admin: 1, inactive: 1 }, takedown: { admin: 1 } },
  '2027-01': { release: { other: 1, unpointed: 1 }, takedown: { ban: 1, other: 1, report: 1, safe_browsing: 1 } },
  '2026-12': { release: { dangling: 1 }, takedown: { report: 2 } },
};

describe('transparencyCounts', () => {
  it('counts live takedown and release rows per UTC month, newest month first, keys in a fixed order; other actions ignored', async () => {
    await seed();
    const months = await readCounts(db, NOW);
    expect(months).toEqual(EXPECTED);
    expect(Object.keys(months)).toEqual(['2027-02', '2027-01', '2026-12']);
    expect(Object.keys(months['2027-01'])).toEqual(['release', 'takedown']);
    expect(Object.keys(months['2027-01'].takedown!)).toEqual(['ban', 'other', 'report', 'safe_browsing']);
  });

  it('months are UTC: one millisecond before midnight on the last day stays in that month', async () => {
    await db.insert(auditLog).values([takedown(new Date('2027-01-31T23:59:59.999Z'), { reason: 'admin' }), takedown(new Date('2027-02-01T00:00:00.000Z'), { reason: 'admin' })]);
    expect(await readCounts(db, NOW)).toEqual({ '2027-02': { takedown: { admin: 1 } }, '2027-01': { takedown: { admin: 1 } } });
  });

  it('adds stored counts to live rows', async () => {
    await db.insert(transparencyCounts).values([
      { month: '2026-11', action: 'takedown', reason: 'report', count: 3 },
      { month: '2027-02', action: 'takedown', reason: 'admin', count: 2 },
    ]);
    await db.insert(auditLog).values(takedown(daysAgo(5), { reason: 'admin' }));
    expect(await readCounts(db, NOW)).toEqual({ '2027-02': { takedown: { admin: 3 } }, '2026-11': { takedown: { report: 3 } } });
  });

  it('reads the stored counts and the live rows in one read-only repeatable-read snapshot', async () => {
    const spy = vi.spyOn(db, 'transaction');
    await readCounts(db, NOW);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][1]).toEqual({ isolationLevel: 'repeatable read', accessMode: 'read only' });
  });

  it('is empty with nothing stored and nothing in the log', async () => {
    expect(await readCounts(db, NOW)).toEqual({});
  });
});

describe('foldIntoCounts', () => {
  it('adds to existing counts (count = count + new) and ignores rows that are not takedowns or releases', async () => {
    await db.insert(transparencyCounts).values({ month: '2026-12', action: 'takedown', reason: 'report', count: 4 });
    await db.transaction((tx) =>
      foldIntoCounts(tx, [
        { action: 'takedown', before: null, after: { reason: 'report' }, at: new Date('2026-12-03T00:00:00Z') },
        { action: 'takedown', before: null, after: { reason: 'nope' }, at: new Date('2026-12-04T00:00:00Z') },
        { action: 'release', before: { reason: 'dangling' }, after: null, at: new Date('2026-11-30T23:00:00Z') },
        { action: 'scan', before: null, after: null, at: new Date('2026-12-04T00:00:00Z') },
        { action: 'claim', before: null, after: { reason: 'report' }, at: new Date('2026-12-04T00:00:00Z') },
      ]),
    );
    const rows = await db.select().from(transparencyCounts).orderBy(transparencyCounts.month, transparencyCounts.action, transparencyCounts.reason);
    expect(rows).toEqual([
      { month: '2026-11', action: 'release', reason: 'dangling', count: 1 },
      { month: '2026-12', action: 'takedown', reason: 'other', count: 1 },
      { month: '2026-12', action: 'takedown', reason: 'report', count: 5 },
    ]);
  });

  it('does nothing for an empty list or a list with no takedowns or releases', async () => {
    await db.transaction(async (tx) => {
      await foldIntoCounts(tx, []);
      await foldIntoCounts(tx, [{ action: 'scan', before: null, after: null, at: NOW }]);
    });
    expect(await db.select().from(transparencyCounts)).toEqual([]);
  });
});

describe('prune folds the takedown and release rows it deletes', () => {
  it('the public totals are the same before and after a prune, and after a second prune', async () => {
    await seed();
    expect(await readCounts(db, NOW)).toEqual(EXPECTED);
    const counts = await prune(deps);
    // 9 takedown/release rows and the scan and delete rows are past 30 days.
    expect(counts.auditLog).toBe(11);
    expect(await readCounts(db, NOW)).toEqual(EXPECTED);
    expect((await prune(deps)).auditLog).toBe(0);
    expect(await readCounts(db, NOW)).toEqual(EXPECTED);
    // The stored rows are only the pruned events; the recent ones are still counted from the log.
    expect(await db.select({ n: sql<number>`sum(${transparencyCounts.count})::int` }).from(transparencyCounts)).toEqual([{ n: 9 }]);
  });

  it('stays exact across small batches (each batch folds what it deleted)', async () => {
    await seed();
    let gone = 0;
    for (let i = 0; i < 10; i++) {
      gone += (await prune(deps, { batch: 2 })).auditLog;
      expect(await readCounts(db, NOW)).toEqual(EXPECTED);
    }
    expect(gone).toBe(11);
  });

  it('stores no pod names, logins or report text', async () => {
    await seed();
    await prune(deps);
    const text = JSON.stringify(await db.select().from(transparencyCounts));
    for (const leak of ['somepod', 'otherpod', '@admin', 'phishing', 'naming someone', 'banned']) expect(text).not.toContain(leak);
  });

  it('a fold that fails rolls back the delete: nothing is lost, and the retry counts each event once', async () => {
    await seed();
    await db.execute(sql`create function fail_fold() returns trigger language plpgsql as $$ begin raise exception 'fold refused'; end $$`);
    await db.execute(sql`create trigger fail_fold before insert on transparency_counts for each row execute function fail_fold()`);
    await expect(prune(deps)).rejects.toThrow();
    expect(await db.select().from(transparencyCounts)).toEqual([]);
    expect(await db.select().from(auditLog)).toHaveLength(15);
    expect(await readCounts(db, NOW)).toEqual(EXPECTED);

    await db.execute(sql`drop trigger fail_fold on transparency_counts`);
    expect((await prune(deps)).auditLog).toBe(11);
    expect(await readCounts(db, NOW)).toEqual(EXPECTED);
  });

  it('a delete that fails at commit rolls back the fold: no double count on retry', async () => {
    await seed();
    // A deferred check runs at commit, after the fold has written: the whole batch must roll back.
    await db.execute(sql`create function fail_delete() returns trigger language plpgsql as $$ begin raise exception 'delete refused'; end $$`);
    await db.execute(sql`create constraint trigger fail_delete after delete on audit_log deferrable initially deferred for each row execute function fail_delete()`);
    await expect(prune(deps)).rejects.toThrow();
    expect(await db.select().from(transparencyCounts)).toEqual([]);
    expect(await db.select().from(auditLog)).toHaveLength(15);
    expect(await readCounts(db, NOW)).toEqual(EXPECTED);

    await db.execute(sql`drop trigger fail_delete on audit_log`);
    expect((await prune(deps)).auditLog).toBe(11);
    expect(await readCounts(db, NOW)).toEqual(EXPECTED);
  });
});
