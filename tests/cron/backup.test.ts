import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { announcements, pods, users } from '@/db/schema';
import { SQL } from '@/lib/backup/sql';
import { BACKUP_SHAPE_VERSION, BACKUP_TABLE_NAMES, readSnapshot } from '@/lib/backup/tables';
import { BACKUP_LEASE_MS, runBackup } from '@/lib/cron/backup';
import { createTestDb } from '../helpers/db';
import { FakeBackupStore } from '../helpers/backup-store';
import { seedBackupSource } from '../backup/seed';
import { NOW } from './helpers';

const DAY = NOW.toISOString().slice(0, 10);
let db: Db;
let store: FakeBackupStore;
let logs: string[];
const deps = (now = NOW) => ({ db, now: () => now });
const puts = () => store.log.filter((l) => l.sql === SQL.putChunk);
const rowsOf = (tbl: string) => store.dayChunks(DAY).filter((c) => c.tbl === tbl).sort((a, b) => a.seq - b.seq).flatMap((c) => JSON.parse(c.data) as Record<string, unknown>[]);

beforeEach(async () => {
  db = await createTestDb();
  await db.delete(announcements); // the migration's seed rows: the chunk counts below are of the rows each test adds
  store = new FakeBackupStore();
  logs = [];
  for (const m of ['error', 'warn', 'info', 'log'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logs.push(a.map(String).join(' ')));
});
afterEach(() => vi.restoreAllMocks());

describe('runBackup', () => {
  it('not configured: skipped, the database is never touched', async () => {
    const untouchable = new Proxy({}, { get: () => { throw new Error('database touched'); } }) as Db;
    expect(await runBackup({ db: untouchable, now: () => NOW }, null)).toEqual({ ok: false, skipped: 'not-configured' });
  });

  it('writes one complete snapshot of exactly the backed-up tables; counts only; logs nothing', async () => {
    const s = await seedBackupSource(db);
    const r = await runBackup(deps(), store);
    expect(r).toEqual({
      ok: true,
      status: 'complete',
      day: DAY,
      tables: { users: 3, provider_accounts: 4, reserved_names: 1, pods: 6, name_requests: 3, ns_requests: 2, mx_requests: 1, shared_txt: 1, dns_records: 3, announcements: 1, transparency_counts: 2 },
      chunks: 11,
      written: 11,
      dropped: 0,
      removedDays: 0,
    });
    const snap = store.snapshots.get(DAY)!;
    expect(snap).toMatchObject({ status: 'complete', schema_version: BACKUP_SHAPE_VERSION, lease_owner: null, lease_until: null });
    expect(Object.keys(JSON.parse(snap.counts!))).toEqual([...BACKUP_TABLE_NAMES]);
    // The table set is exactly this; no audit log, rate limits, abuse reports.
    expect([...new Set(store.dayChunks(DAY).map((c) => c.tbl))].sort()).toEqual([...BACKUP_TABLE_NAMES].sort());
    const all = store.dayChunks(DAY).map((c) => c.data).join('\n');
    expect(all).not.toContain('203.0.113.99'); // the audit row's IP
    expect(all).not.toContain('hmac-of-ip');
    expect(all).not.toContain('reporter@example.com');
    expect(all).not.toMatch(/last_?scan|safe_browsing/i);
    expect(all).not.toContain('admin-login-x'); // who wrote an announcement
    // Only open and approved requests; rejected ones stay out.
    expect(rowsOf('name_requests').map((x) => x.status).sort()).toEqual(['approved', 'open', 'open']);
    expect(rowsOf('ns_requests').map((x) => x.status).sort()).toEqual(['approved', 'open']);
    expect(rowsOf('mx_requests').map((x) => x.status)).toEqual(['approved']);
    // Ban, personal limit and takedown state are in.
    expect(rowsOf('users').find((u) => u.id === s.bob.id)).toMatchObject({ banReason: 'phishing', bannedAt: expect.any(String) });
    expect(rowsOf('users').find((u) => u.id === s.carol.id)).toMatchObject({ podLimit: 10, podLimitReason: 'school club' });
    expect(rowsOf('pods').find((p) => p.id === s.taken.id)).toMatchObject({ status: 'suspended' });
    expect(Object.keys(rowsOf('pods')[0])).not.toContain('lastScan');
    expect(logs).toEqual([]);
    expect(store.closed).toBe(1);
  });

  it('idempotent per UTC day: a second run that day is a no-op (exists), a run the next day writes a new day', async () => {
    await seedBackupSource(db);
    await runBackup(deps(), store);
    const before = store.log.length;
    expect(await runBackup(deps(new Date(NOW.getTime() + 3_600_000)), store)).toEqual({ ok: true, status: 'exists', day: DAY });
    expect(store.log.slice(before).map((l) => l.sql)).not.toContain(SQL.putChunk);
    expect(store.log.slice(before).map((l) => l.sql)).not.toContain(SQL.claim);
    const next = await runBackup(deps(new Date(NOW.getTime() + 86_400_000)), store);
    expect(next).toMatchObject({ ok: true, status: 'complete', day: '2027-03-02' });
    expect(store.snapshots.size).toBe(2);
  });

  it('overlap: two runs at once → one writes the day, the other answers busy and writes nothing', async () => {
    await seedBackupSource(db);
    const [a, b] = await Promise.all([runBackup(deps(), store, { owner: 'run-a' }), runBackup(deps(), store, { owner: 'run-b' })]);
    expect([a, b].map((r) => ('status' in r ? r.status : r)).sort()).toEqual(['busy', 'complete']);
    const loser = a.ok && a.status === 'busy' ? 'run-a' : 'run-b';
    expect(store.log.filter((l) => l.sql === SQL.putChunk && l.args.includes(loser))).toEqual([]);
  });

  it('a live lease held by another run → busy; an expired one is taken over and the day completes', async () => {
    await seedBackupSource(db);
    const writing = { day: DAY, status: 'writing' as const, schema_version: 1, started_at: NOW.toISOString(), finished_at: null, counts: null, sha256: null, lease_owner: 'other', lease_until: NOW.getTime() + 1000 };
    store.snapshots.set(DAY, { ...writing });
    expect(await runBackup(deps(), store)).toEqual({ ok: true, status: 'busy', day: DAY, stale: true });
    expect(puts()).toEqual([]);
    store.snapshots.set(DAY, { ...writing, lease_until: NOW.getTime() - 1 });
    expect(await runBackup(deps(), store)).toMatchObject({ ok: true, status: 'complete' });
  });

  it('a run whose lease is taken over mid-write stops (busy) and never marks the day complete', async () => {
    await db.insert(users).values(Array.from({ length: 4200 }, (_, i) => ({ id: 100_000 + i, login: `u${i}`, ghCreatedAt: NOW })));
    store.beforeBatch = (n) => {
      if (n === 3) Object.assign(store.snapshots.get(DAY)!, { lease_owner: 'thief', lease_until: NOW.getTime() + BACKUP_LEASE_MS });
    };
    expect(await runBackup(deps(), store, { owner: 'me' })).toEqual({ ok: true, status: 'busy', day: DAY, stale: true });
    expect(store.snapshots.get(DAY)!.status).toBe('writing');
  });

  it('out of time: partial (day stays writing, lease released); the next call writes only what differs and the day equals the second read', async () => {
    // 4200 users → 9 user chunks → more than one store batch.
    await db.insert(users).values(Array.from({ length: 4200 }, (_, i) => ({ id: 100_000 + i, login: `u${i}`, ghCreatedAt: NOW })));
    let checks = 0;
    const first = await runBackup(deps(), store, { elapsedMs: () => (checks++ < 1 ? 0 : 1e9) });
    expect(first).toEqual({ ok: true, status: 'partial', day: DAY, written: 8, remaining: 1, stale: true });
    expect(store.snapshots.get(DAY)).toMatchObject({ status: 'writing', lease_owner: null, lease_until: null });

    // Meanwhile one user signs up and the first user changes login (in the first chunk, already written).
    await db.insert(users).values({ id: 999_999, login: 'late', ghCreatedAt: NOW });
    await db.update(users).set({ login: 'renamed' }).where(eq(users.id, 100_000));
    const second = await runBackup(deps(), store);
    expect(second).toMatchObject({ ok: true, status: 'complete', tables: { users: 4201 }, chunks: 9 });
    // Chunk 0 changed, chunk 8 is new; chunks 1–7 were already right.
    expect(second.ok && second.status === 'complete' && second.written).toBe(2);
    const stored = rowsOf('users');
    expect(stored).toHaveLength(4201);
    expect(stored[0]).toMatchObject({ id: 100_000, login: 'renamed' });
    expect(stored.at(-1)).toMatchObject({ id: 999_999, login: 'late' });
  });

  it('leftover chunks from an earlier attempt that no longer exist are dropped before completing', async () => {
    await db.insert(users).values(Array.from({ length: 1200 }, (_, i) => ({ id: 100_000 + i, login: `u${i}`, ghCreatedAt: NOW })));
    let checks = 0;
    await runBackup(deps(), store, { elapsedMs: () => (checks++ < 1 ? 0 : 1e9) }); // all 3 chunks fit in one batch
    expect(store.snapshots.get(DAY)!.status).toBe('complete');
    // Fresh day with a stale third chunk.
    const day2 = '2027-03-02';
    store.chunks.set(`${day2}\u0000users\u00009`, { day: day2, tbl: 'users', seq: 9, rows: 1, sha256: 'x', data: '[]' });
    store.snapshots.set(day2, { day: day2, status: 'writing', schema_version: 1, started_at: '', finished_at: null, counts: null, sha256: null, lease_owner: null, lease_until: null });
    const r = await runBackup(deps(new Date('2027-03-02T03:00:00Z')), store);
    expect(r).toMatchObject({ status: 'complete', dropped: 1 });
    expect(store.dayChunks(day2).map((c) => c.seq).sort()).toEqual([0, 1, 2]);
  });

  it('retention: keeps the newest 14 complete days, removes older ones and stale writing days, with their chunks', async () => {
    await seedBackupSource(db);
    const at = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
    for (let n = 20; n >= 1; n--) {
      const r = await runBackup(deps(at(n)), store);
      expect(r).toMatchObject({ status: 'complete' });
    }
    // An abandoned writing day three days ago (its complete copy is replaced for this test), and one yesterday.
    const d3 = at(3).toISOString().slice(0, 10);
    Object.assign(store.snapshots.get(d3)!, { status: 'writing' });
    const d1 = at(1).toISOString().slice(0, 10);
    Object.assign(store.snapshots.get(d1)!, { status: 'writing' });
    const r = await runBackup(deps(), store);
    expect(r).toMatchObject({ status: 'complete' });
    const days = [...store.snapshots.keys()].sort();
    const complete = days.filter((d) => store.snapshots.get(d)!.status === 'complete');
    // The nightly runs already kept only days 1..14. With d1 and d3 turned into 'writing', the complete days are today,
    // 2 and 4..14: 13, none removed by age. d3 (stale writing) goes; d1 (recent writing) stays.
    expect(complete).toHaveLength(13);
    expect(complete[0]).toBe(at(14).toISOString().slice(0, 10));
    expect(days).toHaveLength(14);
    expect(days).not.toContain(d3);
    expect(days).toContain(d1);
    // No chunk without its day.
    expect([...store.chunks.values()].every((c) => store.snapshots.has(c.day))).toBe(true);
  });

  it('a store failure: 502-style result, lease released, only the error class logged (no URL, token or data)', async () => {
    await seedBackupSource(db);
    store.failWhen = (s) => s.sql === SQL.putChunk;
    expect(await runBackup(deps(), store)).toEqual({ ok: false, error: 'store' });
    expect(store.snapshots.get(DAY)).toMatchObject({ status: 'writing', lease_owner: null });
    expect(logs).toEqual(['Backup failed BackupStoreError']);
  });

  it('a database failure is rethrown (route answers 500) after releasing the lease', async () => {
    const broken = { transaction: async () => { throw new Error('db down alice@example.com'); } } as unknown as Db;
    await expect(runBackup({ db: broken, now: () => NOW }, store)).rejects.toThrow('db down');
    expect(store.snapshots.get(DAY)).toMatchObject({ status: 'writing', lease_owner: null });
    expect(logs.join('\n')).not.toContain('alice');
  });
});

describe('readSnapshot: one consistent read', () => {
  it('reads every table in one read-only repeatable-read transaction', async () => {
    await seedBackupSource(db);
    const spy = vi.spyOn(db, 'transaction');
    const selectSpy = vi.spyOn(db, 'select');
    const data = await readSnapshot(db);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][1]).toEqual({ isolationLevel: 'repeatable read', accessMode: 'read only' });
    expect(selectSpy).not.toHaveBeenCalled(); // every select ran on the transaction
    expect(Object.keys(data)).toEqual([...BACKUP_TABLE_NAMES]);
  });

  it('refuses to read outside such a transaction', async () => {
    const plain = { transaction: (fn: (tx: Db) => Promise<unknown>) => db.transaction((tx) => fn(tx as unknown as Db)) } as unknown as Db;
    await expect(readSnapshot(plain)).rejects.toThrow('not a read-only repeatable read transaction');
  });

  it('a row committed after the read started is not in it; pods come with their owners', async () => {
    const s = await seedBackupSource(db);
    const data = await readSnapshot(db);
    await db.insert(pods).values({ name: 'after-read', userId: s.alice.id, host: 'vercel', records: { '@': { CNAME: 'x.example.net' } } });
    expect(data.pods.map((p) => p.name)).not.toContain('after-read');
    const ids = new Set(data.users.map((u) => u.id));
    expect(data.pods.every((p) => ids.has(p.userId))).toBe(true);
  });
});

describe('runBackup: staleness and resuming across midnight', () => {
  const many = () => db.insert(users).values(Array.from({ length: 4200 }, (_, i) => ({ id: 100_000 + i, login: `u${i}`, ghCreatedAt: NOW })));
  const outOfTime = () => {
    let checks = 0;
    return { elapsedMs: () => (checks++ < 1 ? 0 : 1e9) };
  };
  const completeDay = (day: string) =>
    store.snapshots.set(day, { day, status: 'complete', schema_version: 1, started_at: '', finished_at: '', counts: '{}', sha256: 'x', lease_owner: null, lease_until: null });
  const dayOf = (n: number) => new Date(NOW.getTime() - n * 86_400_000).toISOString().slice(0, 10);

  it('partial is stale with no complete day or the newest older than 2 days; fresh with one 1 or 2 days old', async () => {
    await many();
    const partialWith = async (newest: number | null) => {
      store = new FakeBackupStore();
      if (newest !== null) completeDay(dayOf(newest));
      return runBackup(deps(), store, outOfTime());
    };
    expect(await partialWith(null)).toMatchObject({ status: 'partial', stale: true, written: 8 });
    expect(await partialWith(3)).toMatchObject({ status: 'partial', stale: true });
    expect(await partialWith(2)).toMatchObject({ status: 'partial', stale: false });
    expect(await partialWith(1)).toMatchObject({ status: 'partial', stale: false });
  });

  it('busy is stale or fresh the same way', async () => {
    const lease = { status: 'writing' as const, schema_version: 1, started_at: '', finished_at: null, counts: null, sha256: null, lease_owner: 'other', lease_until: NOW.getTime() + 60_000 };
    store.snapshots.set(DAY, { day: DAY, ...lease });
    expect(await runBackup(deps(), store)).toEqual({ ok: true, status: 'busy', day: DAY, stale: true });
    completeDay(dayOf(1));
    expect(await runBackup(deps(), store)).toEqual({ ok: true, status: 'busy', day: DAY, stale: false });
  });

  it('a long outage keeps the old copies, and the first good night after it removes only beyond 14', async () => {
    await many();
    for (let n = 40; n >= 27; n--) completeDay(dayOf(n));
    expect(await runBackup(deps(), store)).toMatchObject({ status: 'complete', removedDays: 1 });
    const complete = [...store.snapshots.values()].filter((s) => s.status === 'complete').map((s) => s.day).sort();
    expect(complete).toEqual([...Array.from({ length: 13 }, (_, i) => dayOf(39 - i)), DAY]);
  });

  it('a run started at 23:50 that runs out of time finishes after midnight under its own date; then the new day starts', async () => {
    await many();
    const d = '2027-03-01';
    const first = await runBackup(deps(new Date('2027-03-01T23:50:00Z')), store, outOfTime());
    expect(first).toMatchObject({ status: 'partial', day: d, written: 8 });
    const second = await runBackup(deps(new Date('2027-03-02T00:10:00Z')), store);
    expect(second).toMatchObject({ status: 'complete', day: d, written: 1 });
    expect(store.snapshots.get(d)!.status).toBe('complete');
    expect(store.snapshots.has('2027-03-02')).toBe(false);
    expect(await runBackup(deps(new Date('2027-03-02T00:20:00Z')), store)).toMatchObject({ status: 'complete', day: '2027-03-02' });
  });

  it('more than an hour after midnight an unfinished yesterday is left (stale cleanup) and today is written', async () => {
    await many();
    await runBackup(deps(new Date('2027-03-01T23:50:00Z')), store, outOfTime());
    expect(await runBackup(deps(new Date('2027-03-02T02:00:00Z')), store)).toMatchObject({ status: 'complete', day: '2027-03-02' });
    expect(store.snapshots.get('2027-03-01')!.status).toBe('writing');
  });
});
