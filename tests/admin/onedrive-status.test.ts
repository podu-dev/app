import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '@/db/client';
import { cronRuns, mailConnection } from '@/db/schema';
import { oneDriveLine, readOneDriveFacts } from '@/lib/admin/onedrive-status';
import { createTestDb } from '../helpers/db';

const T = (iso: string) => new Date(iso);
const run = (o: { ok?: string; err?: string; code?: string }) => ({ lastOkAt: o.ok ? T(o.ok) : null, lastErrorAt: o.err ? T(o.err) : null, lastError: o.code ?? null });

describe('the OneDrive line', () => {
  it('mail not connected (any other state): off', () => {
    for (const s of ['off_config', 'off_key', 'not_connected', 'needs_reconnect'] as const)
      expect(oneDriveLine(s, { filesAllowed: true, run: run({ ok: '2027-03-01T02:10:00Z' }) }).text).toBe('OneDrive backup: off (mail is not connected).');
  });

  it('connected without the files permission: sign in again', () => {
    expect(oneDriveLine('connected', { filesAllowed: false, run: null })).toEqual({ tone: 'warn', text: 'OneDrive backup needs one more permission. Sign in again in Admin › Email.' });
  });

  it('on with the last copy date; the last failure with its code when it is the latest; no copy yet', () => {
    expect(oneDriveLine('connected', { filesAllowed: true, run: run({ ok: '2027-03-01T02:10:00Z' }) })).toEqual({ tone: 'ok', text: 'OneDrive backup: on, last copy 2027-03-01.', lastCopy: '2027-03-01' });
    expect(oneDriveLine('connected', { filesAllowed: true, run: run({ ok: '2027-02-28T02:10:00Z', err: '2027-03-01T02:10:00Z', code: 'quotaLimitReached' }) })).toEqual({
      tone: 'bad',
      text: 'OneDrive backup failed last time (quotaLimitReached).',
    });
    expect(oneDriveLine('connected', { filesAllowed: true, run: run({ ok: '2027-03-01T02:10:00Z', err: '2027-02-28T02:10:00Z', code: 'http_500' }) }).text).toBe('OneDrive backup: on, last copy 2027-03-01.');
    expect(oneDriveLine('connected', { filesAllowed: true, run: run({ err: '2027-03-01T02:10:00Z', code: '<b>https://x</b>' }) }).text).toBe('OneDrive backup failed last time (error).');
    expect(oneDriveLine('connected', { filesAllowed: true, run: null })).toEqual({ tone: 'info', text: 'OneDrive backup: on, no copy yet.' });
  });
});

describe('readOneDriveFacts', () => {
  let db: Db;
  beforeAll(async () => {
    db = await createTestDb();
  });
  beforeEach(async () => {
    await db.delete(mailConnection);
    await db.delete(cronRuns);
  });

  it('no row: not allowed, no run', async () => {
    expect(await readOneDriveFacts(db)).toEqual({ filesAllowed: false, run: null });
  });

  it('the granted scopes and the backup_onedrive row only', async () => {
    await db.insert(mailConnection).values({ id: 1, mailbox: 'hello@podu.dev', status: 'connected', grantedScopes: 'Files.ReadWrite Mail.Send' });
    await db.insert(cronRuns).values([
      { job: 'backup', lastOkAt: T('2027-03-01T02:00:00Z') },
      { job: 'backup_onedrive', lastOkAt: T('2027-03-01T02:10:00Z'), lastSummary: { day: '2027-03-01', status: 'uploaded' } },
    ]);
    expect(await readOneDriveFacts(db)).toEqual({ filesAllowed: true, run: { lastOkAt: T('2027-03-01T02:10:00Z'), lastErrorAt: null, lastError: null } });
  });
});
