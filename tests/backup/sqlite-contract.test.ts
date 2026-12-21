import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@/db/client';
import { users } from '@/db/schema';
import { SCHEMA, SQL } from '@/lib/backup/sql';
import { listSnapshots, loadSnapshot, restoreSnapshot } from '@/lib/backup/restore';
import { BACKUP_SHAPE_VERSION, readSnapshot } from '@/lib/backup/tables';
import { runBackup } from '@/lib/cron/backup';
import { createTestDb } from '../helpers/db';
import { SqliteBackupStore } from '../helpers/sqlite-backup-store';
import { NOW } from '../cron/helpers';
import { seedBackupSource } from './seed';

/** The statements in src/lib/backup/sql.ts on a real SQLite engine (the dialect libSQL speaks). */
const DAY = NOW.toISOString().slice(0, 10);
let source: Db;
let store: SqliteBackupStore;

beforeEach(async () => {
  source = await createTestDb();
  store = new SqliteBackupStore();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('backup SQL on SQLite', () => {
  it('backup, rerun (exists), list, load and restore round trip', async () => {
    await seedBackupSource(source);
    await source.insert(users).values(Array.from({ length: 1100 }, (_, i) => ({ id: 400_000 + i, login: `w${i}`, ghCreatedAt: NOW })));
    expect(await runBackup({ db: source, now: () => NOW }, store)).toMatchObject({ status: 'complete', chunks: 13 }); // users in 3 chunks, every other table in 1
    expect(await runBackup({ db: source, now: () => NOW }, store)).toEqual({ ok: true, status: 'exists', day: DAY });
    expect((await listSnapshots(store)).map((s) => [s.day, s.status, s.schemaVersion])).toEqual([[DAY, 'complete', BACKUP_SHAPE_VERSION]]);
    const target = await createTestDb();
    await restoreSnapshot(target, await loadSnapshot(store, DAY));
    expect(JSON.parse(JSON.stringify(await readSnapshot(target)))).toEqual(JSON.parse(JSON.stringify(await readSnapshot(source))));
  });

  it('the lease: a live lease blocks a claim, an expired one is taken over; fenced writes need the lease', async () => {
    await store.batch(SCHEMA.map((s) => ({ sql: s, args: [] })));
    const claim = (owner: string, now: number) => store.execute({ sql: SQL.claim, args: [DAY, 1, 'start', owner, now + 100, now] });
    const owner = async () => (await store.execute({ sql: SQL.getSnapshot, args: [DAY] })).rows[0].lease_owner;
    await claim('a', 1000);
    await claim('b', 1050);
    expect(await owner()).toBe('a');
    const put = (who: string) => store.execute({ sql: SQL.putChunk, args: [DAY, 'users', 0, 0, 'h', '[]', DAY, who] });
    expect((await put('b')).rowsAffected).toBe(0);
    expect((await put('a')).rowsAffected).toBe(1);
    expect((await put('a')).rowsAffected).toBe(1); // upsert of the same chunk
    await claim('b', 1100);
    expect(await owner()).toBe('b');
    expect((await store.execute({ sql: SQL.complete, args: ['t', '{}', 'h', DAY, 'a'] })).rowsAffected).toBe(0);
    expect((await store.execute({ sql: SQL.dropChunk, args: [DAY, 'users', 0, DAY, 'a'] })).rowsAffected).toBe(0);
    expect((await store.execute({ sql: SQL.complete, args: ['t', '{}', 'h', DAY, 'b'] })).rowsAffected).toBe(1);
    // A complete day can't be claimed again.
    await claim('c', 99_999);
    expect((await store.execute({ sql: SQL.getSnapshot, args: [DAY] })).rows[0]).toMatchObject({ status: 'complete', lease_owner: null });
  });

  it('retention deletes a day and its chunks, but not a day under a live lease', async () => {
    const at = (n: number) => new Date(NOW.getTime() - n * 86_400_000);
    for (let n = 16; n >= 0; n--) await runBackup({ db: source, now: () => at(n) }, store);
    // Empty source: no chunks; seed one so chunk deletion is exercised.
    await seedBackupSource(source);
    const tomorrow = new Date(NOW.getTime() + 86_400_000);
    await runBackup({ db: source, now: () => tomorrow }, store);
    const days = (await listSnapshots(store)).map((s) => s.day);
    expect(days).toHaveLength(14);
    expect(days[0]).toBe(at(12).toISOString().slice(0, 10));
    const live = 'live-day';
    await store.execute({ sql: SQL.claim, args: [live, 1, 's', 'x', 5000, 0] });
    await store.batch([
      { sql: SQL.deleteDayChunks, args: [live, live, 1000] },
      { sql: SQL.deleteDay, args: [live, 1000] },
    ]);
    expect((await store.execute({ sql: SQL.getSnapshot, args: [live] })).rows).toHaveLength(1);
  });
});
