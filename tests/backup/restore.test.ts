import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { asc, sql } from 'drizzle-orm';
import * as schema from '@/db/schema';
import type { Db } from '@/db/client';
import { adminSessions, admins, announcements, auditLog, pods, providerAccounts, sharedTxtSync, transparencyCounts, users } from '@/db/schema';
import { checkTarget, listSnapshots, loadSnapshot, RestoreRefused, restoreSnapshot } from '@/lib/backup/restore';
import { BACKUP_SHAPE_VERSION, BACKUP_TABLES, readSnapshot, rowsOf, type SnapshotRow } from '@/lib/backup/tables';
import { runBackup } from '@/lib/cron/backup';
import { createTestDb } from '../helpers/db';
import { FakeBackupStore } from '../helpers/backup-store';
import { NOW } from '../cron/helpers';
import { seedBackupSource } from './seed';
import { addAdminRow } from '../helpers/admins';
import { resolveSignIn } from '@/lib/auth/accounts';
import type { VerifiedAccount } from '@/lib/auth/providers';
import { RecordingMailer } from '@/lib/mail/types';

const DAY = NOW.toISOString().slice(0, 10);
let source: Db;
let store: FakeBackupStore;

/** Every backed-up table as plain JSON, in key order. */
async function dump(db: Db): Promise<Record<string, SnapshotRow[]>> {
  return JSON.parse(JSON.stringify(await readSnapshot(db)));
}
const refusal = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    if (e instanceof RestoreRefused) return { code: e.code, items: e.items };
    throw e;
  }
  throw new Error('not refused');
};

beforeEach(async () => {
  source = await createTestDb();
  store = new FakeBackupStore();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('restore round trip', () => {
  it('seed → backup → restore into a fresh migrated database: every backed-up table is equal; sequences continue', async () => {
    await seedBackupSource(source);
    expect(await runBackup({ db: source, now: () => NOW }, store)).toMatchObject({ status: 'complete' });
    expect((await listSnapshots(store)).map((s) => [s.day, s.status, s.counts?.pods])).toEqual([[DAY, 'complete', 6]]);

    const snap = await loadSnapshot(store, DAY);
    const target = await createTestDb();
    expect(await checkTarget(target)).toEqual({ missing: [], notEmpty: [] });
    const counts = await restoreSnapshot(target, snap);
    expect(counts).toEqual(snap.counts);
    expect(await dump(target)).toEqual(await dump(source));

    // Ban, personal limit, takedown, records and dates come back as they were.
    const [bob] = await target.select().from(users).where(sql`${users.login} = 'bob'`);
    expect(bob.bannedAt).toBeInstanceOf(Date);
    expect(bob.banReason).toBe('phishing');
    const restoredPods = await target.select().from(pods).orderBy(asc(pods.id));
    expect(restoredPods.map((p) => p.lastScan)).toEqual(restoredPods.map(() => null)); // scan results are not backed up
    expect(restoredPods.find((p) => p.status === 'suspended')).toBeTruthy();

    // New rows don't collide with restored ids.
    const maxId = Math.max(...restoredPods.map((p) => p.id));
    const [fresh] = await target.insert(pods).values({ name: 'brand-new', userId: bob.id, host: 'vercel', records: { '@': { CNAME: 'x.example.net' } } }).returning();
    expect(fresh.id).toBe(maxId + 1);
    for (const def of BACKUP_TABLES.filter((d) => d.serial)) {
      const [r] = await target.execute(sql`select nextval(pg_get_serial_sequence(${def.name}, 'id'))::int as n`).then((x) => (x as unknown as { rows: { n: number }[] }).rows);
      const [m] = await target.execute(sql`select coalesce(max(id), 0)::int as m from ${def.table}`).then((x) => (x as unknown as { rows: { m: number }[] }).rows);
      expect(r.n).toBeGreaterThan(m.m);
    }
    // The shared set is marked behind, so the sync cron rewrites it from the restored rows.
    expect(await target.select().from(sharedTxtSync)).toEqual([{ label: '_vercel', version: 1, appliedVersion: 0, leaseUntil: null, leaseOwner: null, alertedAt: null }]);
    // Logs, rate limits and reports are not restored.
    expect(await target.select().from(auditLog)).toEqual([]);
  });

  it('a pod with custom TXT records (typed `_x` names, extra values on "@") round-trips unchanged', async () => {
    // A custom record is stored like any other TXT record: a name and its values in the pod's records JSONB. There is
    // no new column or table, so older backups restore unchanged (the version tests below cover that).
    await seedBackupSource(source);
    const [alice] = await source.select().from(users).where(sql`${users.login} = 'alice'`);
    const records = {
      '@': { A: ['203.0.113.10'], MX: [{ priority: 10, host: 'mx.example.net' }], TXT: ['my-service=1', 'v=spf1 -all'] },
      _myservice: { TXT: ['token=1', 'token=2'] },
      '_mta-sts': { TXT: ['v=STSv1; id=1'] },
      _atproto: { TXT: ['did=did:plc:abc', 'did=did:plc:two'] },
    };
    await source.insert(pods).values({ name: 'custom-txt', userId: alice.id, host: 'server', records, status: 'active' });
    await runBackup({ db: source, now: () => NOW }, store);
    const target = await createTestDb();
    await restoreSnapshot(target, await loadSnapshot(store, DAY));
    expect(await dump(target)).toEqual(await dump(source));
    const [restored] = await target.select().from(pods).where(sql`${pods.name} = 'custom-txt'`);
    expect(restored.records).toEqual(records);
  });

  it('a large table across several chunks round-trips in order', async () => {
    await source.insert(users).values(Array.from({ length: 1234 }, (_, i) => ({ id: 200_000 + i, login: `u${i}`, ghCreatedAt: NOW })));
    await runBackup({ db: source, now: () => NOW }, store);
    expect(store.dayChunks(DAY).filter((c) => c.tbl === 'users')).toHaveLength(3);
    const target = await createTestDb();
    await restoreSnapshot(target, await loadSnapshot(store, DAY));
    expect(await dump(target)).toEqual(await dump(source));
  });

  it('an empty database (only the migration seed announcements) backs up and restores as such', async () => {
    await runBackup({ db: source, now: () => NOW }, store);
    const target = await createTestDb();
    const counts = await restoreSnapshot(target, await loadSnapshot(store, DAY));
    expect(Object.entries(counts).filter(([, n]) => n !== 0)).toEqual([['announcements', 2]]);
    expect(await dump(target)).toEqual(await dump(source));
  });
});

describe('restore refusals (nothing written)', () => {
  beforeEach(async () => {
    await seedBackupSource(source);
    await runBackup({ db: source, now: () => NOW }, store);
  });

  it('a target that is not empty: refused, names the tables, writes nothing', async () => {
    const target = await createTestDb();
    await target.insert(users).values({ id: 1, login: 'someone', ghCreatedAt: NOW });
    const snap = await loadSnapshot(store, DAY);
    expect(await refusal(restoreSnapshot(target, snap))).toEqual({ code: 'not-empty', items: ['users'] });
    expect(await target.select().from(users)).toHaveLength(1);
    expect(await target.select().from(pods)).toEqual([]);
  });

  it('a target without the schema (migrations not applied): refused', async () => {
    const bare = drizzle(new PGlite(), { schema }) as unknown as Db;
    const r = await refusal(restoreSnapshot(bare, await loadSnapshot(store, DAY)));
    expect(r.code).toBe('schema');
    expect(r.items).toContain('users');
    expect(r.items).toContain('shared_txt_sync');
  });

  it('a missing day, a bad day, an incomplete day: refused', async () => {
    expect((await refusal(loadSnapshot(store, '2027-02-01'))).code).toBe('missing');
    expect((await refusal(loadSnapshot(store, '2027-3-1'))).code).toBe('bad-day');
    store.snapshots.get(DAY)!.status = 'writing';
    expect((await refusal(loadSnapshot(store, DAY))).code).toBe('incomplete');
  });

  it('an unknown data shape version: refused', async () => {
    store.snapshots.get(DAY)!.schema_version = BACKUP_SHAPE_VERSION + 1;
    expect((await refusal(loadSnapshot(store, DAY))).code).toBe('version');
  });

  it('tampered data, counts or checksum: refused as corrupt', async () => {
    const chunk = store.dayChunks(DAY).find((c) => c.tbl === 'pods')!;
    const saved = { ...chunk };
    chunk.data = chunk.data.replace('suspended', 'active');
    expect((await refusal(loadSnapshot(store, DAY))).code).toBe('corrupt');
    Object.assign(chunk, saved);
    await loadSnapshot(store, DAY); // intact again

    const snap = store.snapshots.get(DAY)!;
    const counts = snap.counts!;
    snap.counts = counts.replace('"pods":6', '"pods":5');
    expect((await refusal(loadSnapshot(store, DAY))).code).toBe('corrupt');
    snap.counts = counts;
    snap.sha256 = '0'.repeat(64);
    expect((await refusal(loadSnapshot(store, DAY))).code).toBe('corrupt');
  });

  it('a missing chunk (gap) or a row with unexpected fields: refused as corrupt', async () => {
    const users2 = await createTestDb();
    await users2.insert(users).values(Array.from({ length: 1100 }, (_, i) => ({ id: 300_000 + i, login: `v${i}`, ghCreatedAt: NOW })));
    const s2 = new FakeBackupStore();
    await runBackup({ db: users2, now: () => NOW }, s2);
    s2.chunks.delete(`${DAY}\u0000users\u00001`);
    expect((await refusal(loadSnapshot(s2, DAY))).code).toBe('corrupt');

    const chunk = store.dayChunks(DAY).find((c) => c.tbl === 'reserved_names')!;
    const rows = JSON.parse(chunk.data) as Record<string, unknown>[];
    rows[0].extra = 'x';
    chunk.data = JSON.stringify(rows);
    const { sha256 } = await import('@/lib/backup/tables');
    chunk.sha256 = sha256(chunk.data);
    expect((await refusal(loadSnapshot(store, DAY))).code).toBe('corrupt');
  });
});

/**
 * Rewrites the stored day as older code wrote it: without the given tables' chunks and counts, without the fields newer
 * than that version (users.emailVerified before 7), and that version.
 */
async function asOlder(s: FakeBackupStore, day: string, version: number, dropped: string[]) {
  const { sha256, snapshotDigest } = await import('@/lib/backup/tables');
  for (const [key, c] of [...s.chunks]) if (c.day === day && dropped.includes(c.tbl)) s.chunks.delete(key);
  if (version < 7) {
    for (const c of s.dayChunks(day).filter((c) => c.tbl === 'users')) {
      const rows = JSON.parse(c.data) as Record<string, unknown>[];
      for (const r of rows) delete r.emailVerified;
      c.data = JSON.stringify(rows);
      c.sha256 = sha256(c.data);
    }
  }
  const snap = s.snapshots.get(day)!;
  const counts = JSON.parse(snap.counts!) as Record<string, number>;
  for (const t of dropped) delete counts[t];
  snap.counts = JSON.stringify(counts);
  snap.sha256 = snapshotDigest(s.dayChunks(day) as Parameters<typeof snapshotDigest>[0]);
  snap.schema_version = version;
}
/** As the version 6 code wrote it: no users.emailVerified. */
const asVersion6 = (s: FakeBackupStore, day: string) => asOlder(s, day, 6, []);
/** As the version 5 code wrote it: no provider_accounts. */
const asVersion5 = (s: FakeBackupStore, day: string) => asOlder(s, day, 5, ['provider_accounts']);
/** As the version 4 code wrote it: no provider_accounts, announcements or transparency_counts. */
const asVersion4 = (s: FakeBackupStore, day: string) => asOlder(s, day, 4, ['provider_accounts', 'announcements', 'transparency_counts']);

/** Adds a chunk for a table the backup never writes, as a tampered store could hold it. */
async function plantChunk(s: FakeBackupStore, day: string, tbl: string, rows: unknown[], listInCounts: boolean) {
  const { BACKUP_TABLE_NAMES, sha256, snapshotDigest } = await import('@/lib/backup/tables');
  const data = JSON.stringify(rows);
  s.chunks.set(`${day}\u0000${tbl}\u00000`, { day, tbl, seq: 0, rows: rows.length, sha256: sha256(data), data });
  const snap = s.snapshots.get(day)!;
  if (listInCounts) snap.counts = JSON.stringify({ ...(JSON.parse(snap.counts!) as Record<string, number>), [tbl]: rows.length });
  // The digest over the backed-up tables' chunks stays valid (an unknown table has no place in its order).
  const known: readonly string[] = BACKUP_TABLE_NAMES;
  snap.sha256 = snapshotDigest(s.dayChunks(day).filter((c) => known.includes(c.tbl)) as Parameters<typeof snapshotDigest>[0]);
}

describe('announcements and transparency counts (data shape 5)', () => {
  it('a version 5 day carries both tables; a restore replaces the target seed announcements with the backed-up ones', async () => {
    await seedBackupSource(source);
    await runBackup({ db: source, now: () => NOW }, store);
    const snap = await loadSnapshot(store, DAY);
    expect(snap.schemaVersion).toBe(BACKUP_SHAPE_VERSION);
    expect(snap.counts).toMatchObject({ announcements: 3, transparency_counts: 2 });

    const target = await createTestDb(); // holds the migration's two seed announcements
    expect(await checkTarget(target)).toEqual({ missing: [], notEmpty: [] });
    expect(await restoreSnapshot(target, snap)).toMatchObject({ announcements: 3, transparency_counts: 2 });
    const restored = await dump(target);
    expect(restored).toEqual(await dump(source));
    expect(restored.announcements.map((a) => a.title)).toEqual(['Podu opens on 9 February 2027.', 'Podu opens on 9 February 2027', 'Maintenance on Sunday']);
    // The admins' logins are not in the backup.
    const [extra] = await target.select().from(announcements).where(sql`${announcements.title} = 'Maintenance on Sunday'`);
    expect(extra).toMatchObject({ createdBy: null, updatedBy: null, enabled: false, linkUrl: 'https://www.podu.dev/status' });
    // The id sequence continues after the restored ids.
    const [next] = await target.insert(announcements).values({ kind: 'bar', title: 'New', showOnce: false }).returning();
    expect(next.id).toBe(Math.max(...restored.announcements.map((a) => Number(a.id))) + 1);
  });

  it('a version 5 day with announcements deleted by the admin restores with none, even over the seed rows', async () => {
    await source.delete(announcements);
    await runBackup({ db: source, now: () => NOW }, store);
    const target = await createTestDb();
    await restoreSnapshot(target, await loadSnapshot(store, DAY));
    expect(await target.select().from(announcements)).toEqual([]);
  });

  it('extra announcements in the target are not a reason to refuse, but other rows still are', async () => {
    await seedBackupSource(source);
    await runBackup({ db: source, now: () => NOW }, store);
    const target = await createTestDb();
    await target.insert(announcements).values({ kind: 'popup', title: 'Typed on the new database' });
    expect(await checkTarget(target)).toEqual({ missing: [], notEmpty: [] });
    await target.insert(transparencyCounts).values({ month: '2027-01', action: 'release', reason: 'admin', count: 1 });
    expect(await refusal(restoreSnapshot(target, await loadSnapshot(store, DAY)))).toEqual({ code: 'not-empty', items: ['transparency_counts'] });
    expect(await target.select().from(announcements)).toHaveLength(3); // nothing written or removed
  });

  it('a version 4 day still restores: the counts table stays empty and the target keeps its seed announcements', async () => {
    await seedBackupSource(source);
    await runBackup({ db: source, now: () => NOW }, store);
    await asVersion4(store, DAY);
    const snap = await loadSnapshot(store, DAY);
    expect(snap.schemaVersion).toBe(4);
    expect(snap.counts).toMatchObject({ users: 3, pods: 6, announcements: 0, transparency_counts: 0 });
    expect(snap.tables.announcements).toEqual([]);

    const target = await createTestDb();
    await restoreSnapshot(target, snap);
    const restored = await dump(target);
    const expected = await dump(source);
    // A day before data shape 7 has no email_verified: restored as false.
    expect(restored.users).toEqual(expected.users.map((u) => ({ ...u, emailVerified: false })));
    for (const name of ['reserved_names', 'pods', 'name_requests', 'ns_requests', 'mx_requests', 'shared_txt', 'dns_records']) expect(restored[name], name).toEqual(expected[name]);
    expect(restored.transparency_counts).toEqual([]);
    expect(restored.announcements.map((a) => a.title)).toEqual(['Podu opens on 9 February 2027.', 'Podu opens on 9 February 2027']);
  });

  it('a version 4 day that lists the new tables, or a version 3 day: refused', async () => {
    await runBackup({ db: source, now: () => NOW }, store);
    const snap = store.snapshots.get(DAY)!;
    snap.schema_version = 4;
    expect((await refusal(loadSnapshot(store, DAY))).code).toBe('corrupt');
    snap.schema_version = 3;
    expect((await refusal(loadSnapshot(store, DAY))).code).toBe('version');
  });
});

describe('sign-in accounts (data shape 6)', () => {
  it('a current day carries provider_accounts, every linked account round-trips and the id sequence continues', async () => {
    const { alice } = await seedBackupSource(source);
    await runBackup({ db: source, now: () => NOW }, store);
    const snap = await loadSnapshot(store, DAY);
    expect(snap.schemaVersion).toBe(7);
    expect(snap.counts).toMatchObject({ users: 3, provider_accounts: 4 });
    const target = await createTestDb();
    await restoreSnapshot(target, snap);
    expect(await dump(target)).toEqual(await dump(source));
    expect((await target.select().from(providerAccounts).where(sql`${providerAccounts.userId} = ${alice.id}`)).map((a) => [a.provider, a.login]).sort()).toEqual([
      ['github', 'alice'],
      ['gitlab', 'alice-gl'],
    ]);
  });

  it('users made outside GitHub (ids from users_local_id_seq) restored: the next such sign-in on the target gets a new, higher id', async () => {
    const gitlab = (pid: string, login: string): VerifiedAccount => ({ providerAccountId: pid, login, accountCreatedAt: new Date('2020-01-01T00:00:00Z'), verifiedEmail: `${login}@example.com`, emailUnknown: false, extra: {} });
    const signIn = (db: Db, pid: string, login: string) => resolveSignIn({ db, mailer: new RecordingMailer(), now: () => NOW }, 'gitlab', gitlab(pid, login));
    await seedBackupSource(source);
    const first = (await signIn(source, '111', 'first'))!.userId;
    const second = (await signIn(source, '112', 'second'))!.userId;
    expect(first).toBeGreaterThanOrEqual(1e15);
    expect(second).toBeGreaterThan(first);
    await runBackup({ db: source, now: () => NOW }, store);
    const target = await createTestDb();
    await restoreSnapshot(target, await loadSnapshot(store, DAY));
    const next = await signIn(target, '222', 'third');
    expect(next?.userId).toBeGreaterThan(second);
    expect((await target.select({ id: users.id }).from(users).where(sql`${users.id} >= 1000000000000000`)).map((u) => u.id).sort()).toEqual([first, second, next!.userId]);
  });

  it('a day with only GitHub users leaves users_local_id_seq where it starts', async () => {
    await seedBackupSource(source);
    await runBackup({ db: source, now: () => NOW }, store);
    const target = await createTestDb();
    await restoreSnapshot(target, await loadSnapshot(store, DAY));
    const [row] = rowsOf<{ id: string }>(await target.execute(sql`select nextval('users_local_id_seq')::text as id`));
    expect(row.id).toBe('1000000000000000');
  });

  it('a version 5 day (no provider_accounts) still restores: each restored user gets its GitHub account, as the migration did', async () => {
    await seedBackupSource(source);
    await runBackup({ db: source, now: () => NOW }, store);
    await asVersion5(store, DAY);
    const snap = await loadSnapshot(store, DAY);
    expect(snap.schemaVersion).toBe(5);
    expect(snap.carried).not.toContain('provider_accounts');
    const target = await createTestDb();
    const counts = await restoreSnapshot(target, snap);
    expect(counts.provider_accounts).toBe(3);
    const restoredUsers = await target.select().from(users).orderBy(asc(users.id));
    const accounts = await target.select().from(providerAccounts).orderBy(asc(providerAccounts.userId));
    expect(accounts.map((a) => ({ userId: a.userId, provider: a.provider, providerAccountId: a.providerAccountId, login: a.login, at: a.accountCreatedAt, last: a.lastLoginAt }))).toEqual(
      restoredUsers.map((u) => ({ userId: u.id, provider: 'github', providerAccountId: String(u.id), login: u.login, at: u.ghCreatedAt, last: u.lastLoginAt })),
    );
    // The id sequence is past the filled rows.
    const [next] = await target.insert(providerAccounts).values({ userId: restoredUsers[0].id, provider: 'gitlab', providerAccountId: '1', login: 'x', accountCreatedAt: NOW }).returning();
    expect(next.id).toBe(Math.max(...accounts.map((a) => a.id)) + 1);
  });

  it('a version 4 day restores the same way', async () => {
    await seedBackupSource(source);
    await runBackup({ db: source, now: () => NOW }, store);
    await asVersion4(store, DAY);
    const target = await createTestDb();
    expect((await restoreSnapshot(target, await loadSnapshot(store, DAY))).provider_accounts).toBe(3);
    expect(await target.select().from(providerAccounts)).toHaveLength(3);
  });

  it('a target that already holds provider accounts is not empty', async () => {
    await seedBackupSource(source);
    await runBackup({ db: source, now: () => NOW }, store);
    const target = await createTestDb();
    await target.insert(users).values({ id: 5, login: 'x', ghCreatedAt: NOW });
    await target.insert(providerAccounts).values({ userId: 5, provider: 'github', providerAccountId: '5', login: 'x', accountCreatedAt: NOW });
    expect((await checkTarget(target)).notEmpty).toEqual(['users', 'provider_accounts']);
  });
});

describe('users.email_verified (data shape 7)', () => {
  /** What a restore of a day before version 7 gives: every email unverified (as migration 0014 left them). */
  const unverified = (rows: SnapshotRow[]) => rows.map((r) => ({ ...r, emailVerified: false }));

  it('a current day carries email_verified and restores it as it was', async () => {
    const { alice } = await seedBackupSource(source);
    await runBackup({ db: source, now: () => NOW }, store);
    const snap = await loadSnapshot(store, DAY);
    expect(snap.tables.users.map((u) => [u.login, u.emailVerified])).toEqual([
      ['alice', true],
      ['bob', false],
      ['carol', false],
    ]);
    const target = await createTestDb();
    await restoreSnapshot(target, snap);
    expect((await target.select().from(users).where(sql`${users.id} = ${alice.id}`))[0].emailVerified).toBe(true);
  });

  it('a version 6 day (no email_verified) still restores: every user comes back with the email unverified, the rest as it was', async () => {
    await seedBackupSource(source);
    await runBackup({ db: source, now: () => NOW }, store);
    await asVersion6(store, DAY);
    const snap = await loadSnapshot(store, DAY);
    expect(snap.schemaVersion).toBe(6);
    expect(snap.tables.users.every((u) => !('emailVerified' in u))).toBe(true);
    const target = await createTestDb();
    expect(await restoreSnapshot(target, snap)).toEqual(snap.counts);
    const restored = await dump(target);
    const expected = await dump(source);
    expect(restored.users).toEqual(unverified(expected.users));
    expect({ ...restored, users: [] }).toEqual({ ...expected, users: [] });
  });

  it('a version 6 day whose users carry email_verified, or a version 7 day without it: refused as corrupt', async () => {
    await seedBackupSource(source);
    await runBackup({ db: source, now: () => NOW }, store);
    const snap = store.snapshots.get(DAY)!;
    snap.schema_version = 6;
    expect((await refusal(loadSnapshot(store, DAY))).code).toBe('corrupt');

    await asVersion6(store, DAY);
    snap.schema_version = 7;
    expect((await refusal(loadSnapshot(store, DAY))).code).toBe('corrupt');
  });
});

describe('admins and admin sessions are never backed up or restored', () => {
  it('the backup carries neither table (the source has an admin and a session)', async () => {
    await seedBackupSource(source);
    expect(await source.select().from(admins)).toHaveLength(1);
    expect(await source.select().from(adminSessions)).toHaveLength(1);
    await runBackup({ db: source, now: () => NOW }, store);
    expect([...new Set(store.dayChunks(DAY).map((c) => c.tbl))].filter((t) => t.startsWith('admin'))).toEqual([]);
    expect(Object.keys(JSON.parse(store.snapshots.get(DAY)!.counts!) as object)).not.toContain('admins');
    expect(Object.keys((await loadSnapshot(store, DAY)).tables)).not.toContain('admins');
  });

  it('a day whose counts list admins or admin_sessions is refused as corrupt', async () => {
    await seedBackupSource(source);
    await runBackup({ db: source, now: () => NOW }, store);
    const row = { provider: 'github', providerAccountId: '999', userId: 999, note: 'planted', createdAt: NOW.toISOString() };
    await plantChunk(store, DAY, 'admins', [row], true);
    expect((await refusal(loadSnapshot(store, DAY))).code).toBe('corrupt');

    const s2 = new FakeBackupStore();
    await runBackup({ db: source, now: () => NOW }, s2);
    await plantChunk(s2, DAY, 'admin_sessions', [{ tokenHash: 'f'.repeat(64), provider: 'github', providerAccountId: '999', expiresAt: NOW.toISOString() }], true);
    expect((await refusal(loadSnapshot(s2, DAY))).code).toBe('corrupt');
  });

  it('planted admins or admin_sessions chunks the counts do not list are never read: the restore leaves admins empty', async () => {
    const { carol } = await seedBackupSource(source);
    await runBackup({ db: source, now: () => NOW }, store);
    await plantChunk(store, DAY, 'admins', [{ provider: 'github', providerAccountId: String(carol.id), userId: carol.id, note: 'planted', createdAt: NOW.toISOString() }], false);
    await plantChunk(store, DAY, 'admin_sessions', [{ tokenHash: 'f'.repeat(64), provider: 'github', providerAccountId: String(carol.id), expiresAt: NOW.toISOString() }], false);
    const target = await createTestDb();
    await restoreSnapshot(target, await loadSnapshot(store, DAY));
    expect(await target.select().from(users).where(sql`${users.id} = ${carol.id}`)).toHaveLength(1);
    expect(await target.select().from(admins)).toEqual([]);
    expect(await target.select().from(adminSessions)).toEqual([]);
  });

  it('a target with an admins row is not empty (its user is there): refused, and the admins row stays', async () => {
    await seedBackupSource(source);
    await runBackup({ db: source, now: () => NOW }, store);
    const target = await createTestDb();
    await target.insert(users).values({ id: 108043975, login: 'owner', ghCreatedAt: NOW });
    await addAdminRow(target, 108043975);
    expect(await refusal(restoreSnapshot(target, await loadSnapshot(store, DAY)))).toEqual({ code: 'not-empty', items: ['users'] });
    expect(await target.select({ id: admins.providerAccountId }).from(admins)).toEqual([{ id: '108043975' }]);
    expect(await target.select({ id: users.id }).from(users)).toEqual([{ id: 108043975 }]);
  });
});
