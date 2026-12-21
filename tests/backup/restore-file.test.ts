import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { gunzipSync, gzipSync } from 'node:zlib';
import type { Db } from '@/db/client';
import { backupFileName, BACKUP_FILE_RE, buildBackupFile, loadSnapshotFile } from '@/lib/backup/file';
import { loadSnapshot, RestoreRefused, restoreSnapshot } from '@/lib/backup/restore';
import { BACKUP_SHAPE_VERSION, BACKUP_TABLE_NAMES, readSnapshot, sha256, type SnapshotRow } from '@/lib/backup/tables';
import { runBackup } from '@/lib/cron/backup';
import { createTestDb } from '../helpers/db';
import { FakeBackupStore } from '../helpers/backup-store';
import { NOW } from '../cron/helpers';
import { seedBackupSource } from './seed';

const DAY = NOW.toISOString().slice(0, 10);
let source: Db;

async function dump(db: Db): Promise<Record<string, SnapshotRow[]>> {
  return JSON.parse(JSON.stringify(await readSnapshot(db)));
}
const refusal = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    if (e instanceof RestoreRefused) return e.code;
    throw e;
  }
  throw new Error('not refused');
};
/** The file's JSON, changed by `edit`, gzipped again. */
const rewrite = (body: Buffer, edit: (doc: Record<string, unknown>) => void) => {
  const doc = JSON.parse(gunzipSync(body).toString('utf8')) as Record<string, unknown>;
  edit(doc);
  return gzipSync(Buffer.from(JSON.stringify(doc)));
};

beforeEach(async () => {
  source = await createTestDb();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('backup file name', () => {
  it('only from a valid day', () => {
    expect(backupFileName('2027-03-01')).toBe('podu-db-2027-03-01.json.gz');
    expect(BACKUP_FILE_RE.test(backupFileName('2027-12-31'))).toBe(true);
    for (const bad of ['2027-3-01', '2027-13-01', '2027-03-00', '../x', '2027-03-01/../../a', '2027-03-01\n', ' 2027-03-01', '2027-03-01.json']) expect(refusal(() => backupFileName(bad)), bad).toBe('bad-day');
  });
});

describe('restore from a downloaded file', () => {
  it('snapshot → gzip file → loadSnapshotFile → restore into a fresh database: equal to the source and to the store restore', async () => {
    await seedBackupSource(source);
    const file = buildBackupFile(await readSnapshot(source), DAY, NOW);
    expect(file.name).toBe(`podu-db-${DAY}.json.gz`);
    const doc = JSON.parse(gunzipSync(file.body).toString('utf8'));
    expect(Object.keys(doc)).toEqual(['format', 'shapeVersion', 'day', 'createdAt', 'counts', 'sha256', 'tables']);
    expect(doc).toMatchObject({ format: 'podu-backup', shapeVersion: BACKUP_SHAPE_VERSION, day: DAY, createdAt: NOW.toISOString(), sha256: file.sha256 });
    expect(Object.keys(doc.tables)).toEqual([...BACKUP_TABLE_NAMES]);
    expect(sha256(JSON.stringify(doc.tables))).toBe(file.sha256);

    const snap = loadSnapshotFile(file.body);
    expect(snap).toMatchObject({ day: DAY, schemaVersion: BACKUP_SHAPE_VERSION, sha256: file.sha256, carried: [...BACKUP_TABLE_NAMES] });
    expect(snap.counts.pods).toBe(6);

    // The same day read back from the store gives the same rows.
    const store = new FakeBackupStore();
    await runBackup({ db: source, now: () => NOW }, store);
    const fromStore = await loadSnapshot(store, DAY);
    expect(snap.tables).toEqual(fromStore.tables);
    expect(snap.counts).toEqual(fromStore.counts);

    const target = await createTestDb();
    expect(await restoreSnapshot(target, snap)).toEqual(snap.counts);
    expect(await dump(target)).toEqual(await dump(source));
  });

  it('refuses a non-empty target (writes nothing)', async () => {
    await seedBackupSource(source);
    const snap = loadSnapshotFile(buildBackupFile(await readSnapshot(source), DAY, NOW).body);
    await expect(restoreSnapshot(source, snap)).rejects.toMatchObject({ code: 'not-empty' });
  });

  it('refuses a tampered, foreign or broken file', async () => {
    await seedBackupSource(source);
    const { body } = buildBackupFile(await readSnapshot(source), DAY, NOW);
    expect(refusal(() => loadSnapshotFile(rewrite(body, (d) => void (d.sha256 = 'f'.repeat(64)))))).toBe('corrupt');
    expect(refusal(() => loadSnapshotFile(rewrite(body, (d) => void ((d.tables as Record<string, SnapshotRow[]>).users[0].login = 'mallory'))))).toBe('corrupt');
    expect(refusal(() => loadSnapshotFile(rewrite(body, (d) => void ((d.counts as Record<string, number>).pods = 5))))).toBe('corrupt');
    expect(refusal(() => loadSnapshotFile(rewrite(body, (d) => void delete (d.tables as Record<string, unknown>).dns_records)))).toBe('corrupt');
    expect(refusal(() => loadSnapshotFile(rewrite(body, (d) => void ((d.tables as Record<string, unknown>).admins = []))))).toBe('corrupt');
    expect(refusal(() => loadSnapshotFile(rewrite(body, (d) => void (d.format = 'other'))))).toBe('corrupt');
    expect(refusal(() => loadSnapshotFile(rewrite(body, (d) => void (d.shapeVersion = 99))))).toBe('version');
    expect(refusal(() => loadSnapshotFile(rewrite(body, (d) => void (d.day = '2027-02-30x'))))).toBe('bad-day');
    expect(refusal(() => loadSnapshotFile(Buffer.from('not gzip')))).toBe('corrupt');
    expect(refusal(() => loadSnapshotFile(gzipSync(Buffer.from('{not json'))))).toBe('corrupt');
    // A row with an extra field fails the row check even with a matching checksum.
    const extra = rewrite(body, (d) => {
      const t = d.tables as Record<string, Record<string, unknown>[]>;
      t.users[0].isAdmin = true;
      t.users[0].sneaky = 1;
      d.sha256 = sha256(JSON.stringify(t));
    });
    expect(refusal(() => loadSnapshotFile(extra))).toBe('corrupt');
  });
  /** A current file rewritten as an older data shape version: the tables and fields that version did not have dropped. */
  const asVersion = (body: Buffer, version: number) =>
    rewrite(body, (d) => {
      const t = d.tables as Record<string, Record<string, unknown>[]>;
      const c = d.counts as Record<string, number>;
      d.shapeVersion = version;
      const drop: string[] = version < 6 ? ['provider_accounts'] : [];
      if (version < 5) drop.push('announcements', 'transparency_counts');
      for (const n of drop) {
        delete t[n];
        delete c[n];
      }
      if (version < 7) for (const u of t.users) delete u.emailVerified;
      d.sha256 = sha256(JSON.stringify(t));
    });

  it('reads older data shape versions like the store restore: a v6 file restores emailVerified as false', async () => {
    await seedBackupSource(source);
    const { body } = buildBackupFile(await readSnapshot(source), DAY, NOW);
    const snap = loadSnapshotFile(asVersion(body, 6));
    expect(snap.schemaVersion).toBe(6);
    expect(snap.tables.users.length).toBeGreaterThan(0);
    for (const u of snap.tables.users) expect(u).not.toHaveProperty('emailVerified');
    const target = await createTestDb();
    await restoreSnapshot(target, snap);
    const users = (await dump(target)).users;
    expect(users.length).toBe(snap.tables.users.length);
    for (const u of users) expect(u.emailVerified).toBe(false);
  });

  it('a v4 file: provider accounts filled from users, newer tables left out', async () => {
    await seedBackupSource(source);
    const { body } = buildBackupFile(await readSnapshot(source), DAY, NOW);
    const snap = loadSnapshotFile(asVersion(body, 4));
    expect(snap.carried).not.toContain('provider_accounts');
    expect(snap.carried).not.toContain('announcements');
    expect(snap.counts.provider_accounts).toBe(0);
    const target = await createTestDb();
    await restoreSnapshot(target, snap);
    const out = await dump(target);
    expect(out.provider_accounts.length).toBe(out.users.length);
  });

  it('refuses a field newer than the file says it is (emailVerified in a v6 file)', async () => {
    await seedBackupSource(source);
    const { body } = buildBackupFile(await readSnapshot(source), DAY, NOW);
    const v6WithField = rewrite(body, (d) => {
      d.shapeVersion = 6;
      d.sha256 = sha256(JSON.stringify(d.tables));
    });
    expect(refusal(() => loadSnapshotFile(v6WithField))).toBe('corrupt');
  });
});
