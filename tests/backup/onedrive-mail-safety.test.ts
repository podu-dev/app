import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { auditLog, cronRuns, mailConnection } from '@/db/schema';
import { ONEDRIVE_JOB, oneDriveStep, runBackupJob, type OneDriveEnv } from '@/lib/cron/onedrive';
import { readConnection } from '@/lib/mail/connection';
import { DelegatedMailer } from '@/lib/mail/graph';
import { createTestDb } from '../helpers/db';
import { FakeBackupStore } from '../helpers/backup-store';
import { CONFIG, json, logged, newKey, SECRETS, seedConnected, TOKEN_URL } from '../mail/fake-microsoft';
import { fakeDrive, UPLOAD_URL } from './fake-drive';
import { seedBackupSource } from './seed';

const NOW = new Date('2027-03-01T02:10:00Z');
const DAY = '2027-03-01';
const MIN = 60_000;
const FILES = 'Files.ReadWrite Mail.Send User.Read openid profile';
const { key } = newKey();
const msg = { to: 'alice@example.com', subject: 'Your pod is live', text: 'Hello Alice' };

let db: Db;
let err: ReturnType<typeof vi.spyOn>;
let elapsed: number;
const deps = () => ({ db, now: () => NOW });
const budget = () => ({ budgetMs: 40_000, elapsedMs: () => elapsed });
const env = (fd: ReturnType<typeof fakeDrive>): OneDriveEnv => ({ config: CONFIG, key, fetchImpl: fd.impl });
const connect = async (grantedScopes: string | null, accessExpiresAt = new Date(NOW.getTime() + 30 * MIN)) => {
  await seedConnected(db, key, { accessExpiresAt });
  await db.update(mailConnection).set({ grantedScopes, lastOkAt: new Date(NOW.getTime() - 60 * MIN) }).where(eq(mailConnection.id, 1));
};
/** The mail row fields a OneDrive failure must never touch. */
const mailFacts = async () => {
  const r = (await readConnection(db))!;
  return { status: r.status, lastOkAt: r.lastOkAt, lastErrorAt: r.lastErrorAt, lastErrorCode: r.lastErrorCode, connectedAt: r.connectedAt, mailbox: r.mailbox, connectedBy: r.connectedBy, updatedAt: r.updatedAt };
};
const odRow = async () => (await db.select().from(cronRuns).where(eq(cronRuns.job, ONEDRIVE_JOB)))[0];
const job = (fd: ReturnType<typeof fakeDrive>, store = new FakeBackupStore()) => runBackupJob(deps(), store, budget(), env(fd));
const mailer = (fetchImpl: typeof fetch) => new DelegatedMailer({ db, config: CONFIG, key, fetchImpl, now: () => NOW });

beforeAll(async () => {
  db = await createTestDb();
  await seedBackupSource(db);
});
beforeEach(async () => {
  await db.delete(mailConnection);
  await db.delete(cronRuns);
  await db.delete(auditLog);
  elapsed = 0;
  err = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  for (const l of logged(err)) for (const s of [...SECRETS, 'UPLOAD-SECRET', 'podu-db-', 'Podu backups']) expect(l).not.toContain(s);
  vi.restoreAllMocks();
});

describe('a connection made before the files permission', () => {
  it('mail sends; the OneDrive step is not-allowed with no drive call; the mail status stays connected', async () => {
    await connect(null);
    const fd = fakeDrive();
    const before = await mailFacts();
    const r = await job(fd);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ok: true, status: 'complete', day: DAY, onedrive: 'not-allowed' });
    expect(fd.calls).toHaveLength(0);
    expect(await mailFacts()).toEqual(before);
    expect(await odRow()).toMatchObject({ lastOkAt: null, lastErrorAt: null, lastSummary: { day: DAY, status: 'not-allowed' } });

    const mail = fakeDrive();
    expect(await mailer(mail.impl).sendChecked(msg)).toBe('sent');
    expect((await readConnection(db))!.status).toBe('connected');
  });
});

describe('a OneDrive failure never touches mail', () => {
  const cases: [string, (c: { url: string; method: string }) => Response | undefined, string][] = [
    ['401 twice', (c) => (c.method === 'PUT' ? json({ error: { code: 'InvalidAuthenticationToken' } }, 401) : undefined), 'InvalidAuthenticationToken'],
    ['403', (c) => (c.method === 'PUT' ? json({ error: { code: 'accessDenied' } }, 403) : undefined), 'accessDenied'],
    ['500', (c) => (c.method === 'PUT' ? json({}, 500) : undefined), 'http_500'],
    ['507 quota', (c) => (c.method === 'PUT' ? json({ error: { code: 'quotaLimitReached' } }, 507) : undefined), 'quotaLimitReached'],
    [
      'timeout',
      (c) => {
        if (c.method === 'PUT') throw new DOMException('timed out', 'TimeoutError');
        return undefined;
      },
      'TimeoutError',
    ],
  ];

  it.each(cases)('%s: backup error recorded in backup_onedrive; mail status and errors unchanged; a later mail send works', async (_l, respond, code) => {
    await connect(FILES);
    const fd = fakeDrive({ respond });
    const before = await mailFacts();
    const r = await job(fd);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'complete', onedrive: 'error' });
    expect(await odRow()).toMatchObject({ lastError: code, lastErrorAt: NOW, lastOkAt: null, lastSummary: { day: DAY, status: 'error' } });
    expect(await mailFacts()).toEqual(before);
    expect(await db.select().from(auditLog).where(eq(auditLog.action, 'mail_needs_reconnect'))).toEqual([]);
    expect(await mailer(fakeDrive().impl).sendChecked(msg)).toBe('sent');
    expect((await readConnection(db))!.status).toBe('connected');
  });

  it.each(['consent_required', 'invalid_grant', 'interaction_required', 'temporarily_unavailable'])(
    'a refused refresh (%s) in the OneDrive step: error only; the row is byte-identical; mail then refreshes and sends',
    async (error) => {
      await connect(FILES, new Date(NOW.getTime() + MIN));
      const fd = fakeDrive({ respond: (c) => (c.url === TOKEN_URL ? json({ error }, 400) : undefined) });
      const before = await readConnection(db);
      const r = await job(fd);
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ onedrive: 'error' });
      expect(fd.driveCalls()).toHaveLength(0);
      expect(await readConnection(db)).toEqual(before);
      expect(await odRow()).toMatchObject({ lastError: error, lastSummary: { day: DAY, status: 'error' } });
      expect(await db.select().from(auditLog).where(eq(auditLog.action, 'mail_needs_reconnect'))).toEqual([]);

      const mail = fakeDrive();
      expect(await mailer(mail.impl).sendChecked(msg)).toBe('sent');
      expect((await readConnection(db))!.status).toBe('connected');
    },
  );

  it('an unreadable stored token: error only, the row unchanged', async () => {
    await connect(FILES, new Date(NOW.getTime() + MIN));
    await db.update(mailConnection).set({ refreshTokenEnc: 'v1.garbage' }).where(eq(mailConnection.id, 1));
    const before = await readConnection(db);
    const fd = fakeDrive();
    expect((await job(fd)).body).toMatchObject({ onedrive: 'error' });
    expect(fd.calls).toHaveLength(0);
    expect(await readConnection(db)).toEqual(before);
  });

  it('a thrown failure inside the step is recorded and never changes the backup answer', async () => {
    await connect(FILES);
    const store = new FakeBackupStore();
    const broken = { ...deps(), db: new Proxy(db, { get: (t, p) => (p === 'select' ? () => { throw new TypeError('boom'); } : Reflect.get(t, p)) }) as Db };
    const r = await runBackupJob(broken, store, budget(), env(fakeDrive()));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ status: 'complete', onedrive: 'error' });
    expect(await odRow()).toMatchObject({ lastError: 'TypeError' });
  });
});

describe('the step in the backup job', () => {
  it('uploads once a day: a later run the same day reports the final status without another upload', async () => {
    await connect(FILES);
    const fd = fakeDrive();
    const store = new FakeBackupStore();
    expect((await job(fd, store)).body).toMatchObject({ status: 'complete', onedrive: 'uploaded' });
    expect(await odRow()).toMatchObject({ lastOkAt: NOW, lastError: null, lastSummary: { day: DAY, status: 'uploaded' } });
    const calls = fd.calls.length;
    expect((await job(fd, store)).body).toMatchObject({ status: 'exists', onedrive: 'uploaded' });
    expect(fd.calls).toHaveLength(calls);
  });

  it('skipped-budget is not recorded and the next run tries again', async () => {
    await connect(FILES);
    const fd = fakeDrive();
    const store = new FakeBackupStore();
    elapsed = 30_000;
    expect((await job(fd, store)).body).toMatchObject({ status: 'complete', onedrive: 'skipped-budget' });
    expect(await odRow()).toBeUndefined();
    elapsed = 0;
    expect((await job(fd, store)).body).toMatchObject({ status: 'exists', onedrive: 'uploaded' });
  });

  it('runs only after today’s copy is complete or exists; never changes a failed or partial answer', async () => {
    await connect(FILES);
    const fd = fakeDrive();
    for (const r of [
      { ok: true as const, status: 'partial' as const, day: DAY, written: 1, remaining: 2, stale: false },
      { ok: true as const, status: 'busy' as const, day: DAY, stale: true },
      { ok: true as const, status: 'complete' as const, day: '2027-02-28', tables: {} as never, chunks: 0, written: 0, dropped: 0, removedDays: 0 },
      { ok: false as const, error: 'store' as const },
    ]) {
      expect(await oneDriveStep(deps(), r, budget(), env(fd))).toBeNull();
    }
    expect(fd.calls).toHaveLength(0);
    expect(await odRow()).toBeUndefined();
  });

  it('not connected (mail not configured): recorded as the final status for today', async () => {
    const fd = fakeDrive();
    const r = await runBackupJob(deps(), new FakeBackupStore(), budget(), { config: null, key: null });
    expect(r.body).toMatchObject({ onedrive: 'not-connected' });
    expect(await odRow()).toMatchObject({ lastSummary: { day: DAY, status: 'not-connected' }, lastOkAt: null, lastErrorAt: null });
    expect(fd.calls).toHaveLength(0);
  });

  it('logs carry no token, upload URL or row value even when the chunk upload fails', async () => {
    await connect(FILES);
    const fd = fakeDrive({ respond: (c) => (c.url === UPLOAD_URL ? json({ error: { code: 'generalException' } }, 500) : undefined) });
    const r = await runBackupJob(deps(), new FakeBackupStore(), budget(), { ...env(fd), simpleMaxBytes: 1 });
    expect(r.body).toMatchObject({ onedrive: 'error' });
    expect(logged(err).length).toBeGreaterThan(0);
    for (const l of logged(err)) for (const s of ['at-0', 'UPLOAD-SECRET', 'upload.example.test', 'alice', 'phishing', 'podu-db-']) expect(l).not.toContain(s);
  });
});
