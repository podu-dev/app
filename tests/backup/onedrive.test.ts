import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { mailConnection } from '@/db/schema';
import { loadSnapshotFile } from '@/lib/backup/file';
import { CHUNK_UNIT, pruneList, runOneDriveBackup, uploadCtx, uploadFile, type OneDriveOptions } from '@/lib/backup/onedrive';
import { createTestDb } from '../helpers/db';
import { CONFIG, json, logged, newKey, SECRETS, seedConnected } from '../mail/fake-microsoft';
import { seedBackupSource } from './seed';
import { DRIVE, fakeDrive, FOLDER_URL, UPLOAD_URL } from './fake-drive';

const NOW = new Date('2027-03-01T02:10:00Z');
const DAY = '2027-03-01';
const NAME = `podu-db-${DAY}.json.gz`;
const MIN = 60_000;
const FILES = 'Files.ReadWrite Mail.Send User.Read openid profile';
const { key } = newKey();

let db: Db;
let err: ReturnType<typeof vi.spyOn>;
let elapsed: number;

const budget = (budgetMs = 40_000) => ({ budgetMs, elapsedMs: () => elapsed });
const opts = (fd: ReturnType<typeof fakeDrive>, over: Partial<OneDriveOptions> = {}): OneDriveOptions => ({ config: CONFIG, key, budget: budget(), fetchImpl: fd.impl, ...over });
const run = (fd: ReturnType<typeof fakeDrive>, over: Partial<OneDriveOptions> = {}) => runOneDriveBackup({ db, now: () => NOW }, opts(fd, over));
const connect = async (grantedScopes: string | null = FILES, accessExpiresAt = new Date(NOW.getTime() + 30 * MIN)) => {
  await seedConnected(db, key, { accessExpiresAt });
  await db.update(mailConnection).set({ grantedScopes }).where(eq(mailConnection.id, 1));
};
const day = (n: number) => new Date(Date.UTC(2027, 1, 28) - n * 86_400_000).toISOString().slice(0, 10);
const file = (d: string) => `podu-db-${d}.json.gz`;

beforeAll(async () => {
  db = await createTestDb();
  await seedBackupSource(db);
});
beforeEach(async () => {
  await db.delete(mailConnection);
  elapsed = 0;
  err = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  // No token, upload URL, file name, address or row value in any log line.
  for (const l of logged(err)) {
    for (const s of [...SECRETS, 'UPLOAD-SECRET', 'upload.example.test', 'podu-db-', 'Podu backups', 'phishing', 'school club']) expect(l).not.toContain(s);
  }
  vi.restoreAllMocks();
});

describe('OneDrive upload', () => {
  it('a small file: one PUT to Podu backups/<day file> with replace, the cached token, a timeout; the file restores', async () => {
    await connect();
    const fd = fakeDrive();
    const r = await run(fd);
    expect(r).toMatchObject({ status: 'uploaded', day: DAY, pruned: 0 });
    const [put, list] = fd.calls;
    expect(put.method).toBe('PUT');
    expect(put.url).toBe(`https://graph.microsoft.com/v1.0/me/drive/root:/Podu%20backups/${NAME}:/content?@microsoft.graph.conflictBehavior=replace`);
    expect(put.headers.Authorization).toBe('Bearer at-0');
    expect(put.signal).toBeInstanceOf(AbortSignal);
    expect(list.url).toBe(`${FOLDER_URL}:/children?$select=id,name,file,folder&$top=200`);
    expect(fd.tokenCalls()).toHaveLength(0);
    expect(fd.names()).toEqual([NAME]);
    const snap = loadSnapshotFile(fd.entries.get(NAME)!.body!);
    expect(snap.day).toBe(DAY);
    expect(snap.counts.pods).toBe(6);
    expect(r.bytes).toBe(fd.entries.get(NAME)!.body!.length);
    expect(err).not.toHaveBeenCalled();
  });

  it('a same-day re-run replaces the file (still one file of that name)', async () => {
    await connect();
    const fd = fakeDrive();
    expect((await run(fd)).status).toBe('uploaded');
    const first = fd.entries.get(NAME)!;
    expect((await run(fd)).status).toBe('uploaded');
    expect(fd.names()).toEqual([NAME]);
    expect(fd.entries.get(NAME)!.id).toBe(first.id);
    expect(fd.calls.filter((c) => c.method === 'PUT').every((c) => c.url.endsWith('conflictBehavior=replace'))).toBe(true);
  });

  it('a large file: folder, upload session with replace, then 320 KiB-multiple chunks without the token, in order', async () => {
    const fd = fakeDrive();
    const body = randomBytes(2 * CHUNK_UNIT + 12_345);
    await uploadFile(uploadCtx(budget(), fd.impl), 'tok-1', NAME, body, { simpleMaxBytes: 100 * 1024, chunkBytes: CHUNK_UNIT });
    const [folder, session, ...chunks] = fd.calls;
    expect(folder).toMatchObject({ method: 'POST', url: `${DRIVE}/root/children` });
    expect(JSON.parse(folder.body!)).toEqual({ name: 'Podu backups', folder: {}, '@microsoft.graph.conflictBehavior': 'fail' });
    expect(session).toMatchObject({ method: 'POST', url: `${FOLDER_URL}/${NAME}:/createUploadSession` });
    expect(session.headers.Authorization).toBe('Bearer tok-1');
    expect(JSON.parse(session.body!)).toEqual({ item: { '@microsoft.graph.conflictBehavior': 'replace' } });
    expect(chunks.map((c) => c.headers['Content-Range'])).toEqual([
      `bytes 0-${CHUNK_UNIT - 1}/${body.length}`,
      `bytes ${CHUNK_UNIT}-${2 * CHUNK_UNIT - 1}/${body.length}`,
      `bytes ${2 * CHUNK_UNIT}-${body.length - 1}/${body.length}`,
    ]);
    for (const c of chunks) {
      expect(c.url).toBe(UPLOAD_URL);
      expect(c.headers).not.toHaveProperty('Authorization');
    }
    expect(fd.entries.get(NAME)!.body!.equals(body)).toBe(true);
  });

  it('the session path from the job: an existing folder (409) is fine; the uploaded file restores', async () => {
    await connect();
    const fd = fakeDrive();
    fd.seed('notes.txt');
    expect(await run(fd, { simpleMaxBytes: 1, chunkBytes: CHUNK_UNIT })).toMatchObject({ status: 'uploaded' });
    expect(fd.calls.map((c) => `${c.method} ${c.url.startsWith(UPLOAD_URL) ? 'upload' : c.url.replace(DRIVE, '')}`).slice(0, 3)).toEqual([
      'POST /root/children',
      `POST /root:/Podu%20backups/${NAME}:/createUploadSession`,
      'PUT upload',
    ]);
    expect(loadSnapshotFile(fd.entries.get(NAME)!.body!).day).toBe(DAY);
  });

  it('refuses a chunk size that is not a multiple of 320 KiB, and any name that is not a backup file', async () => {
    const fd = fakeDrive();
    const ctx = uploadCtx(budget(), fd.impl);
    await expect(uploadFile(ctx, 't', NAME, Buffer.alloc(10), { simpleMaxBytes: 1, chunkBytes: 1000 })).rejects.toMatchObject({ code: 'bad_chunk_size' });
    for (const bad of ['../x.json.gz', `a/${NAME}`, `${NAME}.bak`, 'podu-db-2027-3-01.json.gz']) await expect(uploadFile(ctx, 't', bad, Buffer.alloc(10))).rejects.toMatchObject({ code: 'bad_name' });
    expect(fd.calls).toHaveLength(0);
  });

  it('an expired cached token: one refresh through the shared compare-and-swap, asking only the granted scopes', async () => {
    await connect(FILES, new Date(NOW.getTime() + MIN));
    const fd = fakeDrive();
    expect((await run(fd)).status).toBe('uploaded');
    expect(fd.tokenCalls()).toHaveLength(1);
    expect(new URLSearchParams(fd.tokenCalls()[0].body).get('scope')).toBe(
      'openid offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.Send https://graph.microsoft.com/Files.ReadWrite',
    );
    expect(fd.driveCalls()[0].headers.Authorization).toBe('Bearer at-1');
    const [row] = await db.select().from(mailConnection);
    expect(row).toMatchObject({ status: 'connected', version: 2, lastErrorCode: null, lastErrorAt: null, lastOkAt: null });
  });
});

describe('OneDrive: when it does nothing', () => {
  it('not connected: mail not configured, no key, no row, disconnected, needs_reconnect, another mailbox (no call at all)', async () => {
    const fd = fakeDrive();
    expect((await run(fd, { config: null })).status).toBe('not-connected');
    expect((await run(fd, { key: null })).status).toBe('not-connected');
    expect((await run(fd)).status).toBe('not-connected');
    await connect();
    for (const status of ['disconnected', 'needs_reconnect'] as const) {
      await db.update(mailConnection).set({ status });
      expect((await run(fd)).status).toBe('not-connected');
    }
    await db.update(mailConnection).set({ status: 'connected', mailbox: 'other@podu.dev' });
    expect((await run(fd)).status).toBe('not-connected');
    expect(fd.calls).toHaveLength(0);
  });

  it('no files permission (no stored scopes, or mail scopes only): not-allowed with no Graph call', async () => {
    for (const s of [null, 'Mail.Send User.Read openid profile']) {
      await db.delete(mailConnection);
      await connect(s, new Date(NOW.getTime() + MIN)); // even with a token due for refresh
      const fd = fakeDrive();
      expect((await run(fd)).status).toBe('not-allowed');
      expect(fd.calls).toHaveLength(0);
    }
  });

  it('less than 15 s of the budget left: skipped-budget, no call', async () => {
    await connect();
    const fd = fakeDrive();
    elapsed = 25_001;
    expect((await run(fd)).status).toBe('skipped-budget');
    expect(fd.calls).toHaveLength(0);
  });

  it('time running out between chunks: the upload stops before the next chunk', async () => {
    const fd = fakeDrive({
      respond: (c) => {
        if (c.url === UPLOAD_URL) elapsed = 38_000;
        return undefined;
      },
    });
    const body = randomBytes(2 * CHUNK_UNIT + 1);
    await expect(uploadFile(uploadCtx(budget(), fd.impl), 't', NAME, body, { simpleMaxBytes: 1, chunkBytes: CHUNK_UNIT })).rejects.toMatchObject({ name: 'OutOfTime' });
    expect(fd.calls.filter((c) => c.url === UPLOAD_URL)).toHaveLength(1);
  });

  it('time running out during the upload: skipped-budget, nothing listed or deleted', async () => {
    await connect();
    const fd = fakeDrive({
      respond: (c) => {
        if (c.url.includes('createUploadSession')) elapsed = 38_000;
        return undefined;
      },
    });
    for (let i = 0; i < 20; i++) fd.seed(file(day(i)));
    expect((await run(fd, { simpleMaxBytes: 1, chunkBytes: CHUNK_UNIT })).status).toBe('skipped-budget');
    expect(fd.calls.some((c) => c.url === UPLOAD_URL || c.method === 'DELETE' || c.url.includes(':/children'))).toBe(false);
    expect(fd.names()).toHaveLength(20);
  });
});

describe('OneDrive: prune keeps the newest 14 copies', () => {
  it('deletes only backup files beyond the newest 14 (today included); other names, folders and look-alikes stay', async () => {
    await connect();
    const fd = fakeDrive({ pageSize: 5 });
    for (let i = 0; i < 20; i++) fd.seed(file(day(i)));
    const others = ['notes.txt', 'podu-db-2026-1-01.json.gz', 'podu-db-2026-11-01.json.gz.bak', 'Podu-db-2026-11-02.json.gz', 'podu-db-2026-11-03.json', 'podu-db-2026-11-04.json.gz '];
    for (const n of others) fd.seed(n);
    fd.seed(file('2026-01-02'), { folder: true });
    const r = await run(fd);
    expect(r).toMatchObject({ status: 'uploaded', pruned: 7 });
    const kept = fd.names().filter((n) => /^podu-db-\d{4}-\d{2}-\d{2}\.json\.gz$/.test(n) && n !== file('2026-01-02'));
    expect(kept).toEqual([...Array.from({ length: 13 }, (_, i) => file(day(i))), NAME].sort());
    for (const n of [...others, file('2026-01-02')]) expect(fd.names()).toContain(n);
    // The list followed every next link, and every delete went to /me/drive/items/<id>.
    expect(fd.calls.filter((c) => c.url.includes(':/children')).length).toBeGreaterThan(1);
    for (const c of fd.calls.filter((x) => x.method === 'DELETE')) expect(c.url).toMatch(/^https:\/\/graph\.microsoft\.com\/v1\.0\/me\/drive\/items\/old\d+$/);
  });

  it('pruneList: never the newest or today, only exact backup files, never folders or odd ids', () => {
    const f = (name: string, o: { folder?: boolean; id?: string } = {}) => ({ id: o.id ?? name.replace(/[^a-z0-9]/g, ''), name, ...(o.folder ? { folder: {} } : { file: {} }) });
    const items = [
      f(file('2027-03-01')),
      f(file('2027-02-28')),
      f(file('2027-02-27')),
      f(`x/${file('2027-01-01')}`),
      f('podu-db-2026-1-01.json.gz'),
      f('podu-db-2026-11-01.json.gz.bak'),
      f(file('2026-01-01'), { folder: true }),
      { id: 'nofacet', name: file('2026-01-03') },
      f(file('2026-01-04'), { id: '../../root' }),
      { ...f(file('2026-01-05')), folder: {} },
    ];
    expect(pruneList(items, '2027-03-01', 2)).toEqual([f(file('2027-02-27')).id]);
    expect(pruneList(items, '2027-03-01', 0)).toEqual([f(file('2027-02-28')).id, f(file('2027-02-27')).id]);
    // Future-named copies never push today's file out.
    const future = [f(file('2099-01-01')), f(file('2099-01-02')), f(file('2027-03-01'))];
    expect(pruneList(future, '2027-03-01', 1)).toEqual([f(file('2099-01-01')).id]);
  });

  it('pruneList: an id of only dots is never returned (it would turn the delete URL into the drive itself)', () => {
    const old = (d: string, id: string) => ({ id, name: file(d), file: {} });
    const items = [old('2027-03-01', 'a1'), old('2027-02-28', 'a2'), old('2027-02-27', '..'), old('2027-02-26', '.'), old('2027-02-25', 'A!b.c-d_e')];
    expect(pruneList(items, '2027-03-01', 1)).toEqual(['a2', 'A!b.c-d_e']);
  });

  it('an upload that failed deletes nothing (no list, no delete)', async () => {
    await connect();
    const fd = fakeDrive({ respond: (c) => (c.method === 'PUT' ? json({ error: { code: 'serviceNotAvailable' } }, 503) : undefined) });
    for (let i = 0; i < 20; i++) fd.seed(file(day(i)));
    expect(await run(fd)).toMatchObject({ status: 'error', code: 'serviceNotAvailable' });
    expect(fd.calls.filter((c) => c.method === 'DELETE' || c.url.includes(':/children'))).toEqual([]);
    expect(fd.names()).toHaveLength(20);
  });

  it('a failed clean-up is recorded but the upload stays a success; a next link off Graph is never followed', async () => {
    await connect();
    let fd = fakeDrive({ respond: (c) => (c.method === 'DELETE' ? json({ error: { code: 'accessDenied' } }, 403) : undefined) });
    for (let i = 0; i < 20; i++) fd.seed(file(day(i)));
    expect(await run(fd)).toMatchObject({ status: 'uploaded', pruneError: 'accessDenied' });
    expect(fd.names()).toContain(NAME);

    fd = fakeDrive({ respond: (c) => (c.url.includes(':/children') ? json({ value: [], '@odata.nextLink': 'https://evil.example/next?x=1' }) : undefined) });
    expect(await run(fd)).toMatchObject({ status: 'uploaded', pruneError: 'bad_next_link' });
    expect(fd.calls.some((c) => c.url.startsWith('https://evil.example'))).toBe(false);
  });
});

describe('OneDrive: failures are only backup errors', () => {
  it.each([
    ['403', () => json({ error: { code: 'accessDenied' } }, 403), 'accessDenied'],
    ['500', () => json({}, 500), 'http_500'],
    ['507 quota', () => json({ error: { code: 'quotaLimitReached' } }, 507), 'quotaLimitReached'],
    ['a code with odd characters', () => json({ error: { code: 'bad code <x>' } }, 502), 'http_502'],
  ])('%s → error with a short code', async (_l, res, code) => {
    await connect();
    const fd = fakeDrive({ respond: (c) => (c.method === 'PUT' ? res() : undefined) });
    expect(await run(fd)).toMatchObject({ status: 'error', code });
  });

  it('a timeout or network failure → error with the error class', async () => {
    await connect();
    const fd = fakeDrive({
      respond: (c) => {
        if (c.method === 'PUT') throw new DOMException('The operation timed out.', 'TimeoutError');
        return undefined;
      },
    });
    expect(await run(fd)).toMatchObject({ status: 'error', code: 'TimeoutError' });
  });

  it('401 on the cached token: refreshes once and retries; 401 again → error http_401', async () => {
    await connect();
    let puts = 0;
    const fd = fakeDrive({ respond: (c) => (c.method === 'PUT' && ++puts === 1 ? json({ error: { code: 'InvalidAuthenticationToken' } }, 401) : undefined) });
    expect((await run(fd)).status).toBe('uploaded');
    expect(fd.tokenCalls()).toHaveLength(1);
    expect(fd.calls.filter((c) => c.method === 'PUT').map((c) => c.headers.Authorization)).toEqual(['Bearer at-0', 'Bearer at-1']);

    await db.delete(mailConnection);
    await connect();
    const fd2 = fakeDrive({ respond: (c) => (c.method === 'PUT' ? json({}, 401) : undefined) });
    expect(await run(fd2)).toMatchObject({ status: 'error', code: 'http_401' });
    expect(fd2.tokenCalls()).toHaveLength(1);
  });
});
