import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import type { Db } from '@/db/client';
import { auditLog, mailConnection } from '@/db/schema';
import { getMailStatus, readConnection } from '@/lib/mail/connection';
import { DelegatedMailer, delegatedMailerFromEnv, isPlausibleAddress, mailerFromEnv } from '@/lib/mail/graph';
import { openSealed } from '@/lib/mail/token-crypto';
import { RecordingMailer, noopMailer } from '@/lib/mail/types';
import { failOnUpdate } from '../admin/helpers';
import { CONFIG, SECRETS, SEND_URL, TOKEN_URL, fakeMicrosoft, json, logged, newKey, seedConnected } from './fake-microsoft';

const NOW = new Date('2027-03-01T12:00:00Z');
const MIN = 60_000;
const TO = 'alice@example.com';
const msg = { to: TO, subject: 'Your pod is live', text: 'Hello Alice' };
const { raw: KEY_RAW, key } = newKey();

let db: Db;
let err: ReturnType<typeof vi.spyOn>;
let fms: ReturnType<typeof fakeMicrosoft>[];

const mk = (fm: ReturnType<typeof fakeMicrosoft>, o: { key?: typeof key | null; now?: () => Date } = {}) => {
  fms.push(fm);
  return new DelegatedMailer({ db, config: CONFIG, key: o.key === undefined ? key : o.key, fetchImpl: fm.impl, now: o.now ?? (() => NOW) });
};
const row = async () => (await readConnection(db))!;
const stored = async (purpose: 'mail:refresh' | 'mail:access') => {
  const r = await row();
  const enc = purpose === 'mail:refresh' ? r.refreshTokenEnc : r.accessTokenEnc;
  if (!enc) return null;
  const o = openSealed(key, purpose, enc);
  return o.ok ? o.value : `!${o.reason}`;
};
const reconnectAudits = () => db.select().from(auditLog).where(eq(auditLog.action, 'mail_needs_reconnect'));

beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(async () => {
  await db.delete(mailConnection);
  await db.delete(auditLog);
  fms = [];
  err = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  // Every test: no log line carries a token, secret, address, subject or body, and nothing ever used /users/{id}/sendMail.
  for (const l of logged(err)) for (const s of SECRETS) expect(l).not.toContain(s);
  for (const fm of fms) for (const c of fm.calls) expect(c.url).not.toContain('/users/');
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('DelegatedMailer: sending', () => {
  it('a valid cached token: POST /me/sendMail From MAIL_FROM, plain text, saveToSentItems false; no token call; last_ok_at set', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() + 30 * MIN) });
    const fm = fakeMicrosoft();
    expect(await mk(fm).sendChecked({ ...msg, replyTo: 'support@podu.dev' })).toBe('sent');
    expect(fm.tokenCalls()).toHaveLength(0);
    const [s] = fm.sends();
    expect(fm.calls).toHaveLength(1);
    expect(s.url).toBe(SEND_URL);
    expect(s.method).toBe('POST');
    expect(s.headers.Authorization).toBe('Bearer at-0');
    expect(s.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.parse(s.body!)).toEqual({
      message: {
        subject: 'Your pod is live',
        body: { contentType: 'Text', content: 'Hello Alice' },
        toRecipients: [{ emailAddress: { address: TO } }],
        from: { emailAddress: { address: 'noreply@podu.dev' } },
        replyTo: [{ emailAddress: { address: 'support@podu.dev' } }],
        internetMessageId: expect.stringMatching(/^<[0-9a-f-]{36}@podu\.dev>$/),
      },
      saveToSentItems: false,
    });
    expect((await row()).lastOkAt).toEqual(NOW);
    expect(err).not.toHaveBeenCalled();
  });

  it('every mail gets its own Message-ID on the From domain: <random@podu.dev>', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() + 30 * MIN) });
    const fm = fakeMicrosoft();
    await mk(fm).sendChecked(msg);
    await mk(fm).sendChecked(msg);
    const ids = fm.sends().map((s) => JSON.parse(s.body!).message.internetMessageId);
    expect(ids).toHaveLength(2);
    for (const id of ids) expect(id).toMatch(/^<[0-9a-f-]{36}@podu\.dev>$/);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it('Graph refuses the request with the Message-ID (400): sent once more without it, so mail never breaks', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() + 30 * MIN) });
    let n = 0;
    const fm = fakeMicrosoft({ respond: (c) => (c.url === SEND_URL && n++ === 0 ? json({ error: { code: 'ErrorInvalidProperty', message: 'internetMessageId' } }, 400) : undefined) });
    expect(await mk(fm).sendChecked(msg)).toBe('sent');
    const bodies = fm.sends().map((s) => JSON.parse(s.body!).message);
    expect(bodies).toHaveLength(2);
    expect(bodies[0].internetMessageId).toBeDefined();
    expect(bodies[1]).not.toHaveProperty('internetMessageId');
    expect((await row()).lastOkAt).toEqual(NOW);
  });

  it('a 400 without the Message-ID too: failed after two tries, recorded', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() + 30 * MIN) });
    const fm = fakeMicrosoft({ respond: (c) => (c.url === SEND_URL ? json({ error: { code: 'ErrorInvalidRecipients', message: 'x' } }, 400) : undefined) });
    expect(await mk(fm).sendChecked(msg)).toBe('failed');
    expect(fm.sends()).toHaveLength(2);
    expect(await row()).toMatchObject({ lastErrorCode: 'ErrorInvalidRecipients' });
  });

  it('an HTML message: the body is sent as HTML (the plain-text version is not sent); saveToSentItems stays false', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() + 30 * MIN) });
    const fm = fakeMicrosoft();
    const html = '<!doctype html><html lang="en"><body><p>Hello Alice</p></body></html>';
    expect(await mk(fm).sendChecked({ ...msg, html })).toBe('sent');
    const sent = JSON.parse(fm.sends()[0].body!);
    expect(sent.message.body).toEqual({ contentType: 'HTML', content: html });
    expect(sent.saveToSentItems).toBe(false);
    expect(sent.message.subject).toBe('Your pod is live');
  });

  it('omits replyTo when not given; send() resolves', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() + 30 * MIN) });
    const fm = fakeMicrosoft();
    await expect(mk(fm).send(msg)).resolves.toBeUndefined();
    expect(JSON.parse(fm.sends()[0].body!).message).not.toHaveProperty('replyTo');
  });

  it('within 5 minutes of expiry: refreshes, stores the rotated refresh token and the new access token, bumps version', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() + 4 * MIN), version: 3 });
    const fm = fakeMicrosoft();
    expect(await mk(fm).sendChecked(msg)).toBe('sent');
    const [t] = fm.tokenCalls();
    expect(t.method).toBe('POST');
    expect(t.headers['Content-Type']).toBe('application/x-www-form-urlencoded');
    const form = new URLSearchParams(t.body);
    expect(form.get('grant_type')).toBe('refresh_token');
    expect(form.get('refresh_token')).toBe('rt-0');
    expect(form.get('client_id')).toBe('client-1');
    expect(form.get('client_secret')).toBe('SUPER-SECRET');
    expect(form.get('scope')).toBe('openid offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.Send');
    expect(form.get('grant_type')).not.toBe('client_credentials');
    expect(fm.sends()[0].headers.Authorization).toBe('Bearer at-1');
    expect(await stored('mail:refresh')).toBe('rt-1');
    expect(await stored('mail:access')).toBe('at-1');
    const r = await row();
    expect(r.version).toBe(4);
    expect(r.accessExpiresAt).toEqual(new Date(NOW.getTime() + 3599 * 1000));
    expect(r.refreshTokenEnc).not.toContain('rt-1');
  });

  it('keeps the old refresh token when Microsoft returns none', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() - MIN) });
    const fm = fakeMicrosoft({ respond: (c) => (c.url === TOKEN_URL ? json({ access_token: 'at-9', expires_in: 3600 }) : undefined) });
    expect(await mk(fm).sendChecked(msg)).toBe('sent');
    expect(await stored('mail:refresh')).toBe('rt-0');
    expect(await stored('mail:access')).toBe('at-9');
  });

  it('a 401 on a cached token: one refresh, then the send succeeds', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() + 30 * MIN) });
    let first = true;
    const fm = fakeMicrosoft({ respond: (c) => { if (c.url === SEND_URL && first) { first = false; return new Response(null, { status: 401 }); } return undefined; } });
    expect(await mk(fm).sendChecked(msg)).toBe('sent');
    expect(fm.tokenCalls()).toHaveLength(1);
    expect(fm.sends().map((s) => s.headers.Authorization)).toEqual(['Bearer at-0', 'Bearer at-1']);
    expect((await row()).status).toBe('connected');
  });

  it('one 401 on a freshly refreshed token is transient: one more refresh, then sent; still connected', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() - MIN) });
    let first = true;
    const fm = fakeMicrosoft({ respond: (c) => { if (c.url === SEND_URL && first) { first = false; return new Response(null, { status: 401 }); } return undefined; } });
    expect(await mk(fm).sendChecked(msg)).toBe('sent');
    expect(fm.tokenCalls()).toHaveLength(2);
    expect(fm.sends().map((s) => s.headers.Authorization)).toEqual(['Bearer at-1', 'Bearer at-2']);
    expect(await row()).toMatchObject({ status: 'connected', lastOkAt: NOW });
    expect(await stored('mail:refresh')).toBe('rt-2');
    expect(await reconnectAudits()).toHaveLength(0);
  });

  it('a cached token refused three times: at most 2 refreshes and 3 sendMail calls, then needs_reconnect', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() + 30 * MIN) });
    const fm = fakeMicrosoft({ respond: (c) => (c.url === SEND_URL ? new Response(null, { status: 401 }) : undefined) });
    expect(await mk(fm).sendChecked(msg)).toBe('needs_reconnect');
    expect(fm.tokenCalls()).toHaveLength(2);
    expect(fm.sends().map((s) => s.headers.Authorization)).toEqual(['Bearer at-0', 'Bearer at-1', 'Bearer at-2']);
    expect(await reconnectAudits()).toHaveLength(1);
  });

  it('two fresh 401s but another instance changed the row meanwhile (still connected): failed, recorded as http_401, Admin shows failing', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() - MIN) });
    let sends = 0;
    const fm = fakeMicrosoft({
      respond: async (c) => {
        if (c.url !== SEND_URL) return undefined;
        // On the second 401, another instance refreshes (version bump), so this send's needs-reconnect CAS loses.
        if (++sends === 2) await db.update(mailConnection).set({ version: sql`${mailConnection.version} + 1` });
        return new Response(null, { status: 401 });
      },
    });
    expect(await mk(fm).sendChecked(msg)).toBe('failed');
    expect(await row()).toMatchObject({ status: 'connected', lastErrorCode: 'http_401', lastErrorAt: NOW });
    expect(await reconnectAudits()).toHaveLength(0);
    const env = { GRAPH_TENANT_ID: 't', GRAPH_CLIENT_ID: 'c', GRAPH_CLIENT_SECRET: 's', GRAPH_MAILBOX: 'hello@podu.dev', MAIL_FROM: 'noreply@podu.dev', MAIL_TOKEN_KEY: KEY_RAW };
    expect(await getMailStatus(db, env)).toMatchObject({ state: 'connected', failing: true, lastErrorCode: 'http_401' });
  });

  it('concurrent sends on one instance share one token refresh', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() - MIN), version: 4 });
    const fm = fakeMicrosoft();
    const m = mk(fm);
    expect(await Promise.all([m.sendChecked(msg), m.sendChecked(msg), m.sendChecked(msg)])).toEqual(['sent', 'sent', 'sent']);
    expect(fm.tokenCalls()).toHaveLength(1);
    expect(fm.sends().map((x) => x.headers.Authorization)).toEqual(['Bearer at-1', 'Bearer at-1', 'Bearer at-1']);
    expect((await row()).version).toBe(5);
    // Settled entries are dropped: a later refresh (from the new version) makes its own token call.
    await db.update(mailConnection).set({ accessExpiresAt: new Date(NOW.getTime() - MIN) });
    expect(await m.sendChecked(msg)).toBe('sent');
    expect(fm.tokenCalls()).toHaveLength(2);
  });

  it('a 401 on two freshly refreshed tokens: needs_reconnect, one system audit row', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() - MIN) });
    const fm = fakeMicrosoft({ respond: (c) => (c.url === SEND_URL ? json({ error: { code: 'InvalidAuthenticationToken' } }, 401) : undefined) });
    expect(await mk(fm).sendChecked(msg)).toBe('needs_reconnect');
    expect(fm.tokenCalls()).toHaveLength(2);
    expect(fm.sends()).toHaveLength(2);
    const r = await row();
    expect(r.status).toBe('needs_reconnect');
    expect(r.refreshTokenEnc).toBeNull();
    expect(r.lastErrorCode).toBe('InvalidAuthenticationToken');
    const a = await reconnectAudits();
    expect(a).toHaveLength(1);
    expect(a[0].actor).toBe('system');
    expect(a[0].userId).toBeNull();
  });

  it.each(['invalid_grant', 'interaction_required', 'consent_required'])('token error %s: needs_reconnect once, then no more network calls', async (code) => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() - MIN), version: 5 });
    const fm = fakeMicrosoft({ respond: (c) => (c.url === TOKEN_URL ? json({ error: code, error_description: 'AADSTS70000 SUPER-SECRET' }, 400) : undefined) });
    const m = mk(fm);
    expect(await m.sendChecked(msg)).toBe('needs_reconnect');
    expect(fm.sends()).toHaveLength(0);
    const r = await row();
    expect(r).toMatchObject({ status: 'needs_reconnect', refreshTokenEnc: null, accessTokenEnc: null, lastErrorCode: code, version: 6 });
    const before = fm.calls.length;
    expect(await m.sendChecked(msg)).toBe('needs_reconnect');
    expect(await mk(fm).sendChecked(msg)).toBe('needs_reconnect');
    expect(fm.calls).toHaveLength(before);
    const a = await reconnectAudits();
    expect(a).toHaveLength(1);
    expect(a[0].after).toEqual({ mailbox: 'hello@podu.dev', code });
    expect(JSON.stringify(a[0])).not.toMatch(/rt-|at-/);
  });

  it('another token error (500, invalid_client): failed, recorded, still connected', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() - MIN) });
    const fm = fakeMicrosoft({ respond: (c) => (c.url === TOKEN_URL ? json({ error: 'invalid_client' }, 401) : undefined) });
    expect(await mk(fm).sendChecked(msg)).toBe('failed');
    expect(await row()).toMatchObject({ status: 'connected', lastErrorCode: 'invalid_client', lastErrorAt: NOW });
    expect(await reconnectAudits()).toHaveLength(0);
  });

  it.each(['ErrorSendAsDenied', 'ErrorSendOnBehalfOfDenied'])('Graph refuses the From alias (%s): send_as_denied, code stored, no retry as the mailbox', async (code) => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() + 30 * MIN) });
    const fm = fakeMicrosoft({ respond: (c) => (c.url === SEND_URL ? json({ error: { code, message: `Not allowed for ${TO}` } }, 403) : undefined) });
    expect(await mk(fm).sendChecked(msg)).toBe('send_as_denied');
    expect(fm.sends()).toHaveLength(1);
    expect(fm.calls).toHaveLength(1);
    expect(await row()).toMatchObject({ status: 'connected', lastErrorCode: code, lastOkAt: null });
    expect(logged(err).join('\n')).toContain('From alias');
  });

  it.each([
    [500, { error: { code: 'ErrorInternalServerError' } }, 'ErrorInternalServerError'],
    [429, { error: { code: 'bad code with spaces <x>' } }, 'http_429'],
    [400, 'not json', 'http_400'],
  ])('sendMail %i: failed, sanitised code stored, one log line', async (status, body, code) => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() + 30 * MIN) });
    const fm = fakeMicrosoft({ respond: (c) => (c.url === SEND_URL ? (typeof body === 'string' ? new Response(body, { status }) : json(body, status)) : undefined) });
    expect(await mk(fm).sendChecked(msg)).toBe('failed');
    expect((await row()).lastErrorCode).toBe(code);
    const lines = logged(err);
    // A 400 first retries without our Message-ID (one note), then fails like any other status.
    expect(lines).toHaveLength(status === 400 ? 2 : 1);
    expect(lines.at(-1)).toContain(String(status));
  });

  it('a network error or timeout: failed, the error class logged only', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() + 30 * MIN) });
    const fm = fakeMicrosoft({ respond: (c) => { if (c.url === SEND_URL) throw new TypeError(`fetch failed for ${TO} SUPER-SECRET`); return undefined; } });
    expect(await mk(fm).sendChecked(msg)).toBe('failed');
    expect(logged(err)).toEqual([expect.stringContaining('TypeError')]);
    // The failed send is recorded like any other (a safe class name as the code).
    expect(await row()).toMatchObject({ lastErrorCode: 'TypeError', lastErrorAt: NOW, status: 'connected' });
    const fm1 = fakeMicrosoft({ respond: (c) => { if (c.url === SEND_URL) throw new DOMException('The operation timed out.', 'TimeoutError'); return undefined; } });
    expect(await mk(fm1).sendChecked(msg)).toBe('failed');
    expect((await row()).lastErrorCode).toBe('TimeoutError');
    expect(fm1.sends()).toHaveLength(1);
    await db.update(mailConnection).set({ accessExpiresAt: new Date(NOW.getTime() - MIN) });
    const fm2 = fakeMicrosoft({ respond: (c) => { if (c.url === TOKEN_URL) throw new DOMException('The operation timed out.', 'TimeoutError'); return undefined; } });
    expect(await mk(fm2).sendChecked(msg)).toBe('failed');
    expect((await row()).lastErrorCode).toBe('TimeoutError');
  });

  it('a token refresh by another instance during the send keeps the result (same connection)', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() + 30 * MIN), version: 2 });
    const refreshed = () => db.update(mailConnection).set({ version: 9 });
    const fm = fakeMicrosoft({ respond: async (c) => { if (c.url === SEND_URL) { await refreshed(); return json({ error: { code: 'ErrorInternalServerError' } }, 500); } return undefined; } });
    expect(await mk(fm).sendChecked(msg)).toBe('failed');
    expect(await row()).toMatchObject({ version: 9, lastErrorCode: 'ErrorInternalServerError', lastErrorAt: NOW });
    const fm2 = fakeMicrosoft({ respond: async (c) => { if (c.url === SEND_URL) await db.update(mailConnection).set({ version: 10 }); return undefined; } });
    expect(await mk(fm2).sendChecked(msg)).toBe('sent');
    expect((await row()).lastOkAt).toEqual(NOW);
  });

  it('a reconnect during the send drops the result: the new connection keeps its clean state', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() + 30 * MIN), version: 2 });
    const reconnect = () => db.update(mailConnection).set({ version: 9, connectedAt: new Date(NOW.getTime() - 1000), lastErrorCode: null, lastErrorAt: null, lastOkAt: null });
    const fm = fakeMicrosoft({ respond: async (c) => { if (c.url === SEND_URL) { await reconnect(); return json({ error: { code: 'ErrorInternalServerError' } }, 500); } return undefined; } });
    expect(await mk(fm).sendChecked(msg)).toBe('failed');
    expect(await row()).toMatchObject({ version: 9, lastErrorCode: null, lastErrorAt: null });
    await db.update(mailConnection).set({ connectedAt: new Date('2027-01-01T00:00:00Z') });
    const fm2 = fakeMicrosoft({ respond: async (c) => { if (c.url === SEND_URL) await reconnect(); return undefined; } });
    expect(await mk(fm2).sendChecked(msg)).toBe('sent');
    expect((await row()).lastOkAt).toBeNull();
  });

  it('Graph accepted the mail but the result write fails: still sent, the failure logged by class only', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() + 30 * MIN) });
    const undo = await failOnUpdate(db, 'mail_connection', 'new.last_ok_at is not null');
    try {
      const fm = fakeMicrosoft();
      expect(await mk(fm).sendChecked(msg)).toBe('sent');
      const lines = logged(err);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(/^Mail send result not recorded: \w+$/);
    } finally {
      await undo();
    }
  });

  it('a successful send clears the once-only notices, so a later outage logs again', async () => {
    const fm = fakeMicrosoft();
    const m = mk(fm);
    expect(await m.sendChecked(msg)).toBe('not_connected');
    expect(await m.sendChecked(msg)).toBe('not_connected');
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() + 30 * MIN) });
    expect(await m.sendChecked(msg)).toBe('sent');
    await db.delete(mailConnection);
    expect(await m.sendChecked(msg)).toBe('not_connected');
    expect(logged(err).filter((l) => l.includes('not connected'))).toHaveLength(2);
  });

  it('a row for another mailbox than GRAPH_MAILBOX counts as not connected: nothing sent', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() + 30 * MIN) });
    await db.update(mailConnection).set({ mailbox: 'other@podu.dev' });
    const fm = fakeMicrosoft();
    expect(await mk(fm).sendChecked(msg)).toBe('not_connected');
    expect(fm.calls).toHaveLength(0);
    expect(logged(err)).toEqual([expect.stringContaining('differs from GRAPH_MAILBOX')]);
    await db.update(mailConnection).set({ mailbox: 'HELLO@podu.dev' });
    expect(await mk(fakeMicrosoft()).sendChecked(msg)).toBe('sent');
  });

  it('not connected or disconnected: no network call, logged once per instance', async () => {
    const fm = fakeMicrosoft();
    const m = mk(fm);
    expect(await m.sendChecked(msg)).toBe('not_connected');
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() + 30 * MIN) });
    await db.update(mailConnection).set({ status: 'disconnected', refreshTokenEnc: null, accessTokenEnc: null });
    expect(await m.sendChecked(msg)).toBe('not_connected');
    expect(fm.calls).toHaveLength(0);
    expect(logged(err)).toEqual([expect.stringContaining('not connected')]);
  });

  it('no key: key_invalid, no database or network use, logged once', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() + 30 * MIN) });
    const fm = fakeMicrosoft();
    const m = mk(fm, { key: null });
    expect(await m.sendChecked(msg)).toBe('key_invalid');
    await m.send(msg);
    expect(fm.calls).toHaveLength(0);
    expect(logged(err)).toEqual([expect.stringContaining('MAIL_TOKEN_KEY')]);
  });

  it('the token key changed: needs a reconnect (token_key_changed), no network call, nothing decrypted', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() + 30 * MIN) });
    const fm = fakeMicrosoft();
    expect(await mk(fm, { key: newKey().key }).sendChecked(msg)).toBe('needs_reconnect');
    expect(fm.calls).toHaveLength(0);
    expect((await row()).lastErrorCode).toBe('token_key_changed');
  });

  it.each([
    ['CR/LF injection', 'alice@example.com\r\nBcc: evil@example.com'],
    ['LF only', 'alice@example.com\nx'],
    ['two addresses', 'alice@example.com, bob@example.com'],
    ['two @', 'a@b@example.com'],
    ['no @', 'alice.example.com'],
    ['empty', ''],
    ['too long', `${'a'.repeat(250)}@example.com`],
    ['spaces', 'alice smith@example.com'],
  ])('refuses a recipient with %s: no fetch, one log line', async (_label, to) => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() + 30 * MIN) });
    const fm = fakeMicrosoft();
    expect(await mk(fm).sendChecked({ ...msg, to })).toBe('failed');
    expect(fm.calls).toHaveLength(0);
    expect(logged(err)).toHaveLength(1);
  });

  it('refuses an invalid replyTo the same way', async () => {
    const fm = fakeMicrosoft();
    await mk(fm).send({ ...msg, replyTo: 'x@example.com\r\nBcc: z@example.com' });
    expect(fm.calls).toHaveLength(0);
    expect(logged(err)).toHaveLength(1);
    expect(isPlausibleAddress('noreply@podu.dev')).toBe(true);
  });
});

describe('DelegatedMailer: concurrent refresh race', () => {
  it('two mailers on the same database refresh at once: one wins, its refresh token is stored, both sends succeed', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() + 2 * MIN), version: 7 });
    const fm = fakeMicrosoft({ tokenBarrier: 2 });
    const [a, b] = [mk(fm), mk(fm)];
    expect(await Promise.all([a.sendChecked(msg), b.sendChecked(msg)])).toEqual(['sent', 'sent']);
    // Both refreshed with the same old token; exactly one compare-and-swap won.
    expect(fm.tokenCalls().map((t) => new URLSearchParams(t.body).get('refresh_token'))).toEqual(['rt-0', 'rt-0']);
    const r = await row();
    expect(r.version).toBe(8);
    const access = await stored('mail:access');
    const refresh = await stored('mail:refresh');
    expect(['at-1', 'at-2']).toContain(access);
    // The stored pair is the winner's own pair: nothing mixed, nothing lost.
    expect(refresh).toBe(access!.replace('at-', 'rt-'));
    // The loser read the row again and sent with the winner's token.
    expect(fm.sends().map((s) => s.headers.Authorization)).toEqual([`Bearer ${access}`, `Bearer ${access}`]);
    expect(fm.tokenCalls()).toHaveLength(2);
  });

  it('the loser gets invalid_grant (its refresh token went stale) after the winner stored: it sends with the winner\'s token, stays connected, no audit', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() + 2 * MIN), version: 7 });
    let n = 0;
    const fm = fakeMicrosoft({
      respond: async (c) => {
        if (c.url !== TOKEN_URL) return undefined;
        const i = ++n;
        while (n < 2) await new Promise((r) => setTimeout(r, 2));
        if (i === 1) return json({ access_token: 'at-1', refresh_token: 'rt-1', expires_in: 3599 });
        while ((await row()).version !== 8) await new Promise((r) => setTimeout(r, 2));
        return json({ error: 'invalid_grant' }, 400);
      },
    });
    expect(await Promise.all([mk(fm).sendChecked(msg), mk(fm).sendChecked(msg)])).toEqual(['sent', 'sent']);
    expect(await row()).toMatchObject({ status: 'connected', version: 8 });
    expect(await stored('mail:refresh')).toBe('rt-1');
    expect(fm.sends().map((s) => s.headers.Authorization)).toEqual(['Bearer at-1', 'Bearer at-1']);
    expect(await reconnectAudits()).toHaveLength(0);
  });

  it('after the race, the next send uses the stored token without a refresh', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(NOW.getTime() + 2 * MIN) });
    const fm = fakeMicrosoft({ tokenBarrier: 2 });
    await Promise.all([mk(fm).sendChecked(msg), mk(fm).sendChecked(msg)]);
    const fm2 = fakeMicrosoft();
    expect(await mk(fm2).sendChecked(msg)).toBe('sent');
    expect(fm2.tokenCalls()).toHaveLength(0);
  });
});

describe('mailerFromEnv / delegatedMailerFromEnv', () => {
  const VARS = { GRAPH_TENANT_ID: 't', GRAPH_CLIENT_ID: 'c', GRAPH_CLIENT_SECRET: 's', GRAPH_MAILBOX: 'hello@podu.dev', MAIL_FROM: 'noreply@podu.dev' };
  beforeEach(() => {
    for (const [k, v] of Object.entries(VARS)) vi.stubEnv(k, v);
    vi.stubEnv('MAIL_TOKEN_KEY', newKey().raw);
  });

  it('builds the delegated mailer when every variable is set', () => {
    expect(mailerFromEnv(db)).toBeInstanceOf(DelegatedMailer);
  });

  it.each(Object.keys(VARS))('without %s: the "not configured" mailer, which sends nothing and logs once, naming MAIL_TOKEN_KEY', async (k) => {
    vi.stubEnv(k, '');
    expect(delegatedMailerFromEnv(db)).toBeNull();
    const f = vi.spyOn(globalThis, 'fetch');
    const m = mailerFromEnv(db);
    await expect(m.send(msg)).resolves.toBeUndefined();
    await expect(m.send(msg)).resolves.toBeUndefined();
    expect(f).not.toHaveBeenCalled();
    const lines = logged(err);
    expect(lines).toEqual([expect.stringContaining('Mail is not configured')]);
    expect(lines[0]).toContain('MAIL_TOKEN_KEY');
  });

  it.each([
    ['missing', ''],
    ['invalid', 'c2hvcnQ='],
  ])('MAIL_TOKEN_KEY %s: mail is off (key_invalid), nothing sent', async (_l, v) => {
    vi.stubEnv('MAIL_TOKEN_KEY', v);
    const f = vi.spyOn(globalThis, 'fetch');
    const m = delegatedMailerFromEnv(db)!;
    expect(await m.sendChecked(msg)).toBe('key_invalid');
    expect(f).not.toHaveBeenCalled();
  });
});

describe('RecordingMailer and noopMailer', () => {
  it('records sent messages', async () => {
    const r = new RecordingMailer();
    await r.send(msg);
    expect(r.sent).toEqual([msg]);
  });
  it('noopMailer resolves', async () => {
    await expect(noopMailer.send(msg)).resolves.toBeUndefined();
  });
});
