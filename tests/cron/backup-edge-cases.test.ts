import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, gte } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { announcements, users } from '@/db/schema';
import { SQL } from '@/lib/backup/sql';
import type { BackupStmt, BackupStore } from '@/lib/backup/store';
import { loadSnapshot } from '@/lib/backup/restore';
import { readSnapshot, snapshotDigest } from '@/lib/backup/tables';
import { BACKUP_LEASE_MS, runBackup } from '@/lib/cron/backup';
import { createTestDb } from '../helpers/db';
import { FakeBackupStore } from '../helpers/backup-store';
import { NOW } from './helpers';

/** Edge cases: retention under long outages, and a run that outlives its lease. */
const DAY = NOW.toISOString().slice(0, 10);
const at = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
let db: Db;
let store: FakeBackupStore;

beforeEach(async () => {
  db = await createTestDb();
  await db.delete(announcements); // the migration's seed rows: the chunk counts below are of users only
  store = new FakeBackupStore();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const complete = () => [...store.snapshots.values()].filter((s) => s.status === 'complete').map((s) => s.day).sort();

describe('retention under failures', () => {
  it('20 failed nights never delete anything; the first good night keeps itself (never zero snapshots)', async () => {
    await db.insert(users).values({ id: 1, login: 'a', ghCreatedAt: NOW });
    // 14 good nights, from 34 to 21 days ago.
    for (let n = 34; n >= 21; n--) expect(await runBackup({ db, now: () => at(n) }, store)).toMatchObject({ status: 'complete' });
    expect(complete()).toHaveLength(14);
    // 20 nights where the store fails on every chunk write.
    store.failWhen = (s) => s.sql === SQL.putChunk;
    for (let n = 20; n >= 1; n--) expect(await runBackup({ db, now: () => at(n) }, store)).toEqual({ ok: false, error: 'store' });
    expect(complete()).toHaveLength(14);
    // Recovery: today completes. Retention is by count: the 13 newest old copies stay with today;
    // only the oldest complete day goes, plus 19 stale writing days (yesterday's is kept).
    store.failWhen = undefined;
    const r = await runBackup({ db, now: () => NOW }, store);
    expect(r).toMatchObject({ status: 'complete', removedDays: 20 });
    expect(complete()).toHaveLength(14);
    expect(complete()[0]).toBe(at(33).toISOString().slice(0, 10));
    expect(complete().at(-1)).toBe(DAY);
  });

  it('nights that always run out of time never complete or run retention, and every one is flagged stale (route 500)', async () => {
    await db.insert(users).values(Array.from({ length: 4200 }, (_, i) => ({ id: 100_000 + i, login: `u${i}`, ghCreatedAt: NOW })));
    for (let n = 20; n >= 0; n--) {
      let checks = 0;
      const r = await runBackup({ db, now: () => at(n) }, store, { elapsedMs: () => (checks++ < 1 ? 0 : 1e9) });
      expect(r).toMatchObject({ status: 'partial', remaining: 1, stale: true });
    }
    expect(complete()).toEqual([]);
    // 21 abandoned 'writing' days with all their chunks: never cleaned while no night completes.
    expect(store.snapshots.size).toBe(21);
    expect(store.chunks.size).toBe(21 * 8);
  });
});

describe('a run that outlives its lease', () => {
  it('a stalled run A is fenced after B takes over; the finished day is exactly B\'s read and its digest covers the final chunks', async () => {
    await db.insert(users).values(Array.from({ length: 2600 }, (_, i) => ({ id: 100_000 + i, login: `u${i}`, ghCreatedAt: NOW })));
    const late = new Date(NOW.getTime() + BACKUP_LEASE_MS + 1000);
    let bResult: unknown;
    let stalled = false;
    // A's store: before A's first chunk write, A "stalls" past its lease; meanwhile data changes and B runs fully.
    const aStore: BackupStore = {
      execute: (s) => store.execute(s),
      batch: async (stmts: BackupStmt[]) => {
        if (!stalled && stmts[0]?.sql === SQL.putChunk) {
          stalled = true;
          await db.update(users).set({ login: 'renamed' }).where(eq(users.id, 100_000));
          await db.delete(users).where(gte(users.id, 102_000)); // B has fewer chunks than A
          bResult = await runBackup({ db, now: () => late }, store, { owner: 'B' });
        }
        return store.batch(stmts);
      },
      close: () => {},
    };
    const a = await runBackup({ db, now: () => NOW }, aStore, { owner: 'A' });
    expect(bResult).toMatchObject({ status: 'complete', tables: { users: 2000 }, chunks: 4 });
    expect(a).toEqual({ ok: true, status: 'busy', day: DAY, stale: false });
    // No A-owned chunk write ever landed.
    const aPuts = store.log.filter((l) => l.sql === SQL.putChunk && l.args.at(-1) === 'A');
    expect(aPuts.length).toBeGreaterThan(0);
    const snap = store.snapshots.get(DAY)!;
    expect(snap.status).toBe('complete');
    expect(snapshotDigest(store.dayChunks(DAY) as Parameters<typeof snapshotDigest>[0])).toBe(snap.sha256);
    const loaded = await loadSnapshot(store, DAY);
    expect(JSON.parse(JSON.stringify(loaded.tables))).toEqual(JSON.parse(JSON.stringify(await readSnapshot(db))));
  });

  it('resume after a partial where rows were deleted: earlier chunks that no longer match are rewritten or dropped', async () => {
    await db.insert(users).values(Array.from({ length: 4200 }, (_, i) => ({ id: 100_000 + i, login: `u${i}`, ghCreatedAt: NOW })));
    let checks = 0;
    expect(await runBackup({ db, now: () => NOW }, store, { elapsedMs: () => (checks++ < 1 ? 0 : 1e9) })).toMatchObject({ status: 'partial', written: 8 });
    await db.delete(users).where(eq(users.id, 100_250)); // shifts every chunk from 0 on
    await db.delete(users).where(gte(users.id, 103_100)); // 3099 rows → 7 chunks: stored chunk 7 must be dropped
    const r = await runBackup({ db, now: () => NOW }, store);
    expect(r).toMatchObject({ status: 'complete', chunks: 7, dropped: 1, tables: { users: 3099 } });
    const snap = store.snapshots.get(DAY)!;
    expect(snapshotDigest(store.dayChunks(DAY) as Parameters<typeof snapshotDigest>[0])).toBe(snap.sha256);
    const loaded = await loadSnapshot(store, DAY);
    expect(JSON.parse(JSON.stringify(loaded.tables))).toEqual(JSON.parse(JSON.stringify(await readSnapshot(db))));
  });
});

describe('store config: never plaintext', () => {
  it('a URL with a query string is refused: libsql://...?tls=0 would become plain http, ?authToken= a token in the URL', async () => {
    const { backupConfigFromEnv } = await import('@/lib/backup/store');
    const env = (url: string) => ({ TURSO_DATABASE_URL: url, TURSO_AUTH_TOKEN: 'tok' });
    expect(backupConfigFromEnv(env('libsql://db.example.com:8080?tls=0'))).toBeNull();
    expect(backupConfigFromEnv(env('libsql://db.example.com:8080/?TLS=0'))).toBeNull();
    expect(backupConfigFromEnv(env('libsql://db.example.com'))).not.toBeNull();
    expect(backupConfigFromEnv(env('https://db.example.com?authToken=x'))).toBeNull();
    expect(backupConfigFromEnv(env('https://db.example.com'))).not.toBeNull();
  });
});

describe('the midnight grace boundary', () => {
  it('00:59:59 finishes yesterday; 01:00:00 writes today and never touches yesterday', async () => {
    await db.insert(users).values(Array.from({ length: 4200 }, (_, i) => ({ id: 100_000 + i, login: `u${i}`, ghCreatedAt: NOW })));
    const out = () => {
      let checks = 0;
      return { elapsedMs: () => (checks++ < 1 ? 0 : 1e9) };
    };
    await runBackup({ db, now: () => new Date('2027-03-01T23:55:00Z') }, store, out());
    expect(await runBackup({ db, now: () => new Date('2027-03-02T00:59:59Z') }, store, { elapsedMs: () => 1e9 })).toMatchObject({ status: 'partial', day: '2027-03-01' });
    const putsBefore = store.log.filter((l) => l.sql === SQL.putChunk && l.args[0] === '2027-03-01').length;
    expect(await runBackup({ db, now: () => new Date('2027-03-02T01:00:00Z') }, store)).toMatchObject({ status: 'complete', day: '2027-03-02' });
    expect(store.log.filter((l) => l.sql === SQL.putChunk && l.args[0] === '2027-03-01')).toHaveLength(putsBefore);
    expect(store.snapshots.get('2027-03-01')!.status).toBe('writing');
  });
});
