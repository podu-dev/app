import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import type { Db } from '@/db/client';
import { auditLog, mailConnection } from '@/db/schema';
import { casTokens, disconnectMailbox, getMailStatus, isReplay, markNeedsReconnect, readConnection, recordError, recordOk, rowStamp, saveConnection } from '@/lib/mail/connection';
import { CONFIG, newKey, seedConnected } from './fake-microsoft';

const NOW = new Date('2027-03-01T12:00:00Z');
const { raw, key } = newKey();
const ENV = { GRAPH_TENANT_ID: CONFIG.tenantId, GRAPH_CLIENT_ID: CONFIG.clientId, GRAPH_CLIENT_SECRET: CONFIG.clientSecret, GRAPH_MAILBOX: CONFIG.mailbox, MAIL_FROM: CONFIG.from, MAIL_TOKEN_KEY: raw, AUTH_URL: 'https://dash.podu.dev' };
const sealed = { refreshEnc: 'v1.x', accessEnc: 'v1.y', accessExpiresAt: NOW };

let db: Db;
beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(async () => {
  await db.delete(mailConnection);
  await db.delete(auditLog);
});
afterEach(() => vi.restoreAllMocks());

describe('mail_connection table', () => {
  it('holds one row only (id = 1) and a known status', async () => {
    await expect(db.insert(mailConnection).values({ id: 2, mailbox: 'x', status: 'connected' })).rejects.toThrow();
    await expect(db.insert(mailConnection).values({ id: 1, mailbox: 'x', status: 'weird' as 'connected' })).rejects.toThrow();
  });
});

describe('getMailStatus (a database read only)', () => {
  it('never calls the network', async () => {
    const f = vi.spyOn(globalThis, 'fetch');
    await seedConnected(db, key, { accessExpiresAt: NOW });
    await getMailStatus(db, ENV);
    expect(f).not.toHaveBeenCalled();
  });

  it('off_config when a Graph variable is missing, off_key when the key is missing or invalid', async () => {
    expect((await getMailStatus(db, { ...ENV, MAIL_FROM: '' })).state).toBe('off_config');
    expect((await getMailStatus(db, { ...ENV, MAIL_TOKEN_KEY: undefined })).state).toBe('off_key');
    expect((await getMailStatus(db, { ...ENV, MAIL_TOKEN_KEY: 'c2hvcnQ=' })).state).toBe('off_key');
  });

  it('not_connected without a row (mailbox from the config) or when disconnected', async () => {
    expect(await getMailStatus(db, ENV)).toEqual({ state: 'not_connected', problem: null, mailbox: null, expectedMailbox: 'hello@podu.dev', connectedAt: null, lastOkAt: null, lastErrorAt: null, lastErrorCode: null, sendAsDenied: false, failing: false, linked: false, authUrlMissing: false });
    await seedConnected(db, key, { accessExpiresAt: NOW });
    await db.update(mailConnection).set({ status: 'disconnected' });
    expect((await getMailStatus(db, ENV)).state).toBe('not_connected');
  });

  it('connected with the dates; a SendAs error later than the last success sets sendAsDenied and failing', async () => {
    await seedConnected(db, key, { accessExpiresAt: NOW, at: new Date('2027-02-01T08:00:00Z') });
    const earlier = new Date(NOW.getTime() - 60_000);
    await db.update(mailConnection).set({ lastOkAt: earlier, lastErrorAt: NOW, lastErrorCode: 'ErrorSendAsDenied' });
    expect(await getMailStatus(db, ENV)).toEqual({
      state: 'connected',
      problem: null,
      mailbox: 'hello@podu.dev',
      expectedMailbox: 'hello@podu.dev',
      connectedAt: '2027-02-01T08:00:00.000Z',
      lastOkAt: earlier.toISOString(),
      lastErrorAt: NOW.toISOString(),
      lastErrorCode: 'ErrorSendAsDenied',
      sendAsDenied: true,
      failing: true,
      linked: true,
      authUrlMissing: false,
    });
  });

  it('failing: an error later than the last success, or an error and no success; a later success clears it (and a stale SendAs flag)', async () => {
    await seedConnected(db, key, { accessExpiresAt: NOW });
    expect((await getMailStatus(db, ENV)).failing).toBe(false);
    await db.update(mailConnection).set({ lastErrorAt: NOW, lastErrorCode: 'invalid_client' });
    expect(await getMailStatus(db, ENV)).toMatchObject({ state: 'connected', failing: true, sendAsDenied: false });
    await db.update(mailConnection).set({ lastErrorCode: 'ErrorSendAsDenied', lastOkAt: new Date(NOW.getTime() + 1000) });
    expect(await getMailStatus(db, ENV)).toMatchObject({ state: 'connected', failing: false, sendAsDenied: false });
    await db.update(mailConnection).set({ lastOkAt: NOW });
    expect((await getMailStatus(db, ENV)).failing).toBe(false);
  });

  it('the mailbox fact is the stored one; instructions use GRAPH_MAILBOX (expectedMailbox)', async () => {
    await seedConnected(db, key, { accessExpiresAt: NOW });
    await db.update(mailConnection).set({ mailbox: 'old@podu.dev' });
    expect(await getMailStatus(db, ENV)).toMatchObject({ state: 'not_connected', problem: 'mailbox_differs', mailbox: 'old@podu.dev', expectedMailbox: 'hello@podu.dev' });
  });

  it('needs_reconnect as stored, or when the stored token was sealed with another key (key_changed) or is damaged (token_unreadable)', async () => {
    await seedConnected(db, key, { accessExpiresAt: NOW });
    expect(await getMailStatus(db, { ...ENV, MAIL_TOKEN_KEY: newKey().raw })).toMatchObject({ state: 'needs_reconnect', problem: 'key_changed', linked: true });
    const [r] = await db.select().from(mailConnection);
    await db.update(mailConnection).set({ refreshTokenEnc: r.refreshTokenEnc!.slice(0, -4) + 'AAAA' });
    expect(await getMailStatus(db, ENV)).toMatchObject({ state: 'needs_reconnect', problem: 'token_unreadable' });
    await db.update(mailConnection).set({ refreshTokenEnc: 'not-sealed' });
    expect(await getMailStatus(db, ENV)).toMatchObject({ state: 'needs_reconnect', problem: 'token_unreadable' });
    await db.update(mailConnection).set({ status: 'needs_reconnect' });
    expect(await getMailStatus(db, ENV)).toMatchObject({ state: 'needs_reconnect', problem: null });
  });

  it('a row for another mailbox than GRAPH_MAILBOX: not_connected (mailbox_differs), still linked so it can be disconnected', async () => {
    await seedConnected(db, key, { accessExpiresAt: NOW });
    await db.update(mailConnection).set({ mailbox: 'other@podu.dev' });
    expect(await getMailStatus(db, ENV)).toMatchObject({ state: 'not_connected', problem: 'mailbox_differs', linked: true });
    await db.update(mailConnection).set({ mailbox: 'Hello@Podu.dev' });
    expect((await getMailStatus(db, ENV)).state).toBe('connected');
  });

  it('off_key with a row is still linked (Disconnect needs no key); AUTH_URL missing or invalid is reported', async () => {
    await seedConnected(db, key, { accessExpiresAt: NOW });
    expect(await getMailStatus(db, { ...ENV, MAIL_TOKEN_KEY: '' })).toMatchObject({ state: 'off_key', linked: true });
    expect((await getMailStatus(db, { ...ENV, AUTH_URL: undefined })).authUrlMissing).toBe(true);
    expect((await getMailStatus(db, { ...ENV, AUTH_URL: 'ftp://dash.podu.dev' })).authUrlMissing).toBe(true);
  });
});

describe('compare-and-swap and transitions', () => {
  it('casTokens writes only at the version it read', async () => {
    await seedConnected(db, key, { accessExpiresAt: NOW, version: 2 });
    expect(await casTokens(db, 1, sealed)).toBe(false);
    expect(await casTokens(db, 2, sealed)).toBe(true);
    expect(await casTokens(db, 2, sealed)).toBe(false);
    expect((await readConnection(db))!).toMatchObject({ version: 3, refreshTokenEnc: 'v1.x' });
  });

  it('casTokens never revives a row that is no longer connected', async () => {
    await seedConnected(db, key, { accessExpiresAt: NOW, version: 2 });
    await db.update(mailConnection).set({ status: 'disconnected', refreshTokenEnc: null });
    expect(await casTokens(db, 2, sealed)).toBe(false);
    expect((await readConnection(db))!.refreshTokenEnc).toBeNull();
  });

  it('markNeedsReconnect: one transition, one system audit row, even when two callers race', async () => {
    await seedConnected(db, key, { accessExpiresAt: NOW, version: 2 });
    const r = await Promise.all([markNeedsReconnect(db, 2, 'invalid_grant', NOW), markNeedsReconnect(db, 2, 'invalid_grant', NOW)]);
    expect(r.filter(Boolean)).toHaveLength(1);
    expect(await db.select().from(auditLog).where(eq(auditLog.action, 'mail_needs_reconnect'))).toHaveLength(1);
    expect(await readConnection(db)).toMatchObject({ status: 'needs_reconnect', version: 3, refreshTokenEnc: null, accessTokenEnc: null });
  });

  it('markNeedsReconnect leaves updated_at alone (it marks connect and disconnect only)', async () => {
    await seedConnected(db, key, { accessExpiresAt: NOW, version: 2, at: NOW });
    expect(await markNeedsReconnect(db, 2, 'invalid_grant', new Date(NOW.getTime() + 30_000))).toBe(true);
    expect((await readConnection(db))!).toMatchObject({ updatedAt: NOW, lastErrorAt: new Date(NOW.getTime() + 30_000) });
  });

  it('recordOk / recordError write only on the connection (connected_at) the send used, and only while connected', async () => {
    const gen = new Date('2027-01-01T00:00:00Z');
    await seedConnected(db, key, { accessExpiresAt: NOW, version: 4, at: gen });
    await recordOk(db, NOW, new Date(gen.getTime() - 1000));
    await recordError(db, 'x', NOW, new Date(gen.getTime() - 1000));
    expect((await readConnection(db))!).toMatchObject({ lastOkAt: null, lastErrorCode: null });
    await db.update(mailConnection).set({ version: 9 });
    await recordOk(db, NOW, gen);
    await recordError(db, 'x', NOW, gen);
    expect((await readConnection(db))!).toMatchObject({ lastOkAt: NOW, lastErrorCode: 'x', version: 9 });
    await db.update(mailConnection).set({ status: 'needs_reconnect', lastErrorCode: 'invalid_grant' });
    await recordError(db, 'late', NOW, gen);
    expect((await readConnection(db))!.lastErrorCode).toBe('invalid_grant');
  });

  it('disconnectMailbox: false without a row or when already disconnected; one audit row per real disconnect', async () => {
    const admin = { id: 1, login: 'boss' };
    expect(await disconnectMailbox(db, admin, NOW)).toBe(false);
    await seedConnected(db, key, { accessExpiresAt: NOW });
    const connectedAt = (await readConnection(db))!.connectedAt;
    await db.update(mailConnection).set({ lastOkAt: NOW, lastErrorAt: NOW, lastErrorCode: 'x' });
    expect(await disconnectMailbox(db, admin, NOW)).toBe(true);
    // The send facts go; connected_at stays for the replay check.
    expect((await readConnection(db))!).toMatchObject({ lastOkAt: null, lastErrorAt: null, lastErrorCode: null, connectedBy: null, connectedAt, updatedAt: NOW });
    expect(await disconnectMailbox(db, admin, NOW)).toBe(false);
    expect(await db.select().from(auditLog).where(eq(auditLog.action, 'mail_disconnect'))).toHaveLength(1);
  });

  it('saveConnection saves only while the row matches the stamp; the audit row only when saved', async () => {
    const admin = { id: 1, login: 'boss' };
    const t = { refreshEnc: 'v1.r', accessEnc: 'v1.a', accessExpiresAt: NOW };
    const audits = () => db.select().from(auditLog).where(eq(auditLog.action, 'mail_connect'));
    // No row at the start: insert once; a second insert from a 0/0 stamp loses.
    expect(await saveConnection(db, admin, 'hello@podu.dev', t, NOW, rowStamp(null))).toBe(true);
    expect(await saveConnection(db, admin, 'hello@podu.dev', t, NOW, rowStamp(null))).toBe(false);
    // A row at the start: update while unchanged, not after a disconnect.
    const stamp = rowStamp(await readConnection(db));
    const later = new Date(NOW.getTime() + 1000);
    expect(await saveConnection(db, admin, 'hello@podu.dev', t, later, stamp)).toBe(true);
    expect((await readConnection(db))!).toMatchObject({ version: 2, connectedAt: later });
    const stamp2 = rowStamp(await readConnection(db));
    await disconnectMailbox(db, admin, new Date(NOW.getTime() + 2000));
    expect(await saveConnection(db, admin, 'hello@podu.dev', t, new Date(NOW.getTime() + 3000), stamp2)).toBe(false);
    expect((await readConnection(db))!.status).toBe('disconnected');
    expect(await audits()).toHaveLength(2);
  });

  it('saveConnection matches a stored updated_at with microseconds (database default) at ms precision', async () => {
    await db.execute(sql`insert into mail_connection (id, mailbox, status, connected_at, updated_at) values (1, 'hello@podu.dev', 'disconnected', null, '2027-03-01T12:00:00.123456Z')`);
    const stamp = rowStamp(await readConnection(db));
    expect(stamp).toEqual({ connectedAtMs: 0, updatedAtMs: Date.parse('2027-03-01T12:00:00.123Z') });
    expect(await saveConnection(db, { id: 1, login: 'boss' }, 'hello@podu.dev', { refreshEnc: 'v1.r', accessEnc: 'v1.a', accessExpiresAt: NOW }, NOW, stamp)).toBe(true);
  });

  it('isReplay: the row changed since the stamp (connect or disconnect), never a clock comparison', async () => {
    expect(isReplay(null, rowStamp(null))).toBe(false);
    expect(rowStamp(null)).toEqual({ connectedAtMs: 0, updatedAtMs: 0 });
    await seedConnected(db, key, { accessExpiresAt: NOW, at: NOW, version: 2 });
    const stamp = rowStamp(await readConnection(db));
    expect(stamp).toEqual({ connectedAtMs: NOW.getTime(), updatedAtMs: NOW.getTime() });
    expect(isReplay(null, stamp)).toBe(true);
    // A token refresh (version) or a needs-reconnect change leaves the stamp valid.
    expect(await casTokens(db, 2, sealed)).toBe(true);
    expect(await markNeedsReconnect(db, 3, 'invalid_grant', new Date(NOW.getTime() + 1000))).toBe(true);
    expect(isReplay(await readConnection(db), stamp)).toBe(false);
    // A disconnect (updated_at) or a new connect (connected_at) makes it stale.
    expect(await disconnectMailbox(db, { id: 1, login: 'boss' }, new Date(NOW.getTime() + 2000))).toBe(true);
    expect(isReplay(await readConnection(db), stamp)).toBe(true);
    const row = (await readConnection(db))!;
    expect(isReplay({ ...row, updatedAt: NOW, connectedAt: new Date(NOW.getTime() + 1) }, stamp)).toBe(true);
  });
});
