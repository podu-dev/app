import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import { ensureAdmin, testAdminToken } from '../helpers/admins';
import { setAdminCookie } from '../helpers/admin-cookie';
import type { Db } from '@/db/client';
import { adminSessions, auditLog, mailConnection, users } from '@/db/schema';
import { hashToken } from '@/lib/admin/session';
import { disconnectMailbox, getMailStatus, markNeedsReconnect, readConnection } from '@/lib/mail/connection';
import { readFlow } from '@/lib/mail/oauth';
import { openSealed } from '@/lib/mail/token-crypto';
import { CONFIG, ME_URL, SECRETS, SEND_URL, TOKEN_URL, fakeMicrosoft, json, logged, newKey, seedConnected } from '../mail/fake-microsoft';
import { ADMIN, makeDeps } from './helpers';

const h = vi.hoisted(() => ({ session: null as null | { user: { id: number; login: string } }, deps: null as unknown }));
vi.mock('@/auth', () => ({ auth: async () => (await import('../helpers/session')).withSignIn(h.session) }));
vi.mock('@/lib/deps', () => ({ getDeps: () => h.deps }));

import * as connect from '@/app/api/admin/mail/connect/route';
import * as callback from '@/app/api/admin/mail/callback/route';
import * as testMail from '@/app/api/admin/mail/test/route';
import * as disconnect from '@/app/api/admin/mail/disconnect/route';

const DASH = 'https://dash.podu.dev';
const OTHER_ADMIN = { id: 2, login: 'second' };
const T0 = new Date('2027-03-01T12:00:00Z');
const MIN = 60_000;
const { raw: KEY_RAW, key } = newKey();

let db: Db;
let clock: Date;
let fm: ReturnType<typeof fakeMicrosoft>;
const spies: ReturnType<typeof vi.spyOn>[] = [];

const useMicrosoft = (o: Parameters<typeof fakeMicrosoft>[0] = {}) => {
  fm = fakeMicrosoft(o);
  vi.stubGlobal('fetch', fm.impl);
};
const asAdmin = (u: { id: number; login: string } = ADMIN) => {
  h.session = { user: u };
  // That admin's browser, with its own admin session cookie.
  setAdminCookie(testAdminToken(u.id));
};

type AnyHandler = (req: Request, ctx?: unknown) => Promise<Response>;
const post = (handler: AnyHandler, o: { origin?: string | null; json?: boolean; url?: string; headers?: Record<string, string> } = {}) => {
  const headers: Record<string, string> = { 'content-type': o.json ? 'application/json' : 'application/x-www-form-urlencoded', ...o.headers };
  if (o.origin !== null) headers.origin = o.origin ?? DASH;
  return handler(new Request(o.url ?? `${DASH}/api/admin/mail/x`, { method: 'POST', headers, body: o.json ? '{}' : '' }), { params: Promise.resolve({}) });
};
const get = (handler: AnyHandler, query: string, o: { cookie?: string; url?: string; headers?: Record<string, string> } = {}) =>
  handler(new Request(`${o.url ?? `${DASH}/api/admin/mail/callback`}?${query}`, { headers: { ...(o.cookie ? { cookie: o.cookie } : {}), ...o.headers } }), { params: Promise.resolve({}) });

/** Starts a sign-in as the current admin: the flow cookie (name=value) and the authorize URL. */
async function start() {
  const r = await post(connect.POST as AnyHandler);
  expect(r.status).toBe(303);
  const setCookie = r.headers.get('set-cookie')!;
  return { cookie: setCookie.split(';')[0], setCookie, authorize: new URL(r.headers.get('location')!) };
}
const finishWith = (s: { cookie: string; authorize: URL }, extra: Record<string, string> = {}) =>
  get(callback.GET as AnyHandler, new URLSearchParams({ code: 'the-code', state: s.authorize.searchParams.get('state')!, session_state: 'x', ...extra }).toString(), { cookie: s.cookie });
/** The callback's result; by default it must clear the flow cookie, `kept` = it must leave the cookie alone. */
const resultOf = (r: Response, o: { kept?: boolean } = {}) => {
  expect(r.status).toBe(303);
  const loc = r.headers.get('location')!;
  expect(loc).toMatch(new RegExp(`^${DASH}/admin/mail\\?result=[a-z_]+$`));
  if (o.kept) expect(r.headers.get('set-cookie')).toBeNull();
  else expect(r.headers.get('set-cookie')).toMatch(/^__Host-podu_mail_oauth=; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=0$/);
  return new URL(loc).searchParams.get('result');
};
/** The admin routes' plain 404: no redirect, no cookie. */
const expectNotFound = async (r: Response) => {
  expect(r.status).toBe(404);
  expect(await r.json()).toEqual({ error: 'Not found.' });
  expect(r.headers.get('location')).toBeNull();
  expect(r.headers.get('set-cookie')).toBeNull();
};
const audits = (action: string) => db.select().from(auditLog).where(eq(auditLog.action, action));
const open = (purpose: 'mail:refresh' | 'mail:access', v: string | null) => {
  const o = openSealed(key, purpose, v ?? '');
  return o.ok ? o.value : null;
};

beforeAll(async () => {
  db = await createTestDb();
  await db.insert(users).values([
    { id: ADMIN.id, login: ADMIN.login, ghCreatedAt: new Date('2020-01-01') },
    { id: OTHER_ADMIN.id, login: OTHER_ADMIN.login, ghCreatedAt: new Date('2020-01-01') },
  ]);
  await ensureAdmin(db, ADMIN.id);
  await ensureAdmin(db, OTHER_ADMIN.id);
});
beforeEach(async () => {
  await db.delete(mailConnection);
  await db.delete(auditLog);
  clock = T0;
  h.deps = { ...makeDeps(db), now: () => clock };
  h.session = null;
  vi.stubEnv('AUTH_URL', DASH);
  vi.stubEnv('GRAPH_TENANT_ID', CONFIG.tenantId);
  vi.stubEnv('GRAPH_CLIENT_ID', CONFIG.clientId);
  vi.stubEnv('GRAPH_CLIENT_SECRET', CONFIG.clientSecret);
  vi.stubEnv('GRAPH_MAILBOX', CONFIG.mailbox);
  vi.stubEnv('MAIL_FROM', CONFIG.from);
  vi.stubEnv('MAIL_ADMIN_TO', 'admin@podu.dev');
  vi.stubEnv('MAIL_TOKEN_KEY', KEY_RAW);
  useMicrosoft();
  for (const m of ['error', 'log', 'warn', 'info'] as const) spies.push(vi.spyOn(console, m).mockImplementation(() => {}));
});
afterEach(() => {
  // Nothing printed anywhere carries a token, the secret, the code, an address or the cookie.
  for (const s of spies) for (const l of logged(s)) for (const x of [...SECRETS, KEY_RAW, 'admin@podu.dev']) expect(l).not.toContain(x);
  for (const c of fm.calls) expect(c.url).not.toContain('/users/');
  spies.length = 0;
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const ALL: [string, AnyHandler][] = [
  ['connect POST', connect.POST as AnyHandler],
  ['connect GET', connect.GET as AnyHandler],
  ['connect PUT', connect.PUT as AnyHandler],
  ['connect PATCH', connect.PATCH as AnyHandler],
  ['connect DELETE', connect.DELETE as AnyHandler],
  ['callback GET', callback.GET as AnyHandler],
  ['callback POST', callback.POST as AnyHandler],
  ['callback PUT', callback.PUT as AnyHandler],
  ['callback PATCH', callback.PATCH as AnyHandler],
  ['callback DELETE', callback.DELETE as AnyHandler],
  ['test POST', testMail.POST as AnyHandler],
  ['test GET', testMail.GET as AnyHandler],
  ['test DELETE', testMail.DELETE as AnyHandler],
  ['disconnect POST', disconnect.POST as AnyHandler],
  ['disconnect GET', disconnect.GET as AnyHandler],
  ['disconnect DELETE', disconnect.DELETE as AnyHandler],
];

describe('mail routes: admins only', () => {
  it.each(ALL)('%s: 404 Not found without a session and for a non-admin, before anything else', async (_n, handler) => {
    await seedConnected(db, key, { accessExpiresAt: new Date(T0.getTime() + 30 * MIN) });
    const before = await readConnection(db);
    for (const session of [null, { user: { id: 99, login: 'plain' } }]) {
      h.session = session;
      const r = await handler(new Request(`${DASH}/api/admin/mail/x?code=c&state=s`, { method: 'POST', headers: { origin: DASH, 'content-type': 'application/json', cookie: '__Host-podu_mail_oauth=x' }, body: '{}' }), { params: Promise.resolve({}) });
      expect(r.status).toBe(404);
      expect(await r.json()).toEqual({ error: 'Not found.' });
      expect(r.headers.get('set-cookie')).toBeNull();
      expect(r.headers.get('location')).toBeNull();
    }
    expect(fm.calls).toHaveLength(0);
    expect(await readConnection(db)).toEqual(before);
    expect(await db.select().from(auditLog)).toHaveLength(0);
  });

  it('an admin gets 405 for a method a route does not have', async () => {
    asAdmin();
    expect((await (connect.GET as AnyHandler)(new Request(DASH))).status).toBe(405);
  });
});

describe('POST /api/admin/mail/connect', () => {
  it('303 to the Microsoft authorize URL with PKCE S256, state, account picker and login hint; sets the sealed flow cookie', async () => {
    asAdmin();
    const { setCookie, authorize } = await start();
    expect(`${authorize.origin}${authorize.pathname}`).toBe('https://login.microsoftonline.com/tenant-1/oauth2/v2.0/authorize');
    const q = authorize.searchParams;
    expect(Object.fromEntries([...q.entries()].filter(([k]) => !['state', 'code_challenge'].includes(k)))).toEqual({
      client_id: 'client-1',
      response_type: 'code',
      redirect_uri: 'https://dash.podu.dev/api/admin/mail/callback',
      response_mode: 'query',
      scope: 'openid offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.Send https://graph.microsoft.com/Files.ReadWrite',
      code_challenge_method: 'S256',
      prompt: 'select_account',
      login_hint: 'hello@podu.dev',
    });
    expect(q.get('state')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(setCookie).toMatch(/^__Host-podu_mail_oauth=v1\.[0-9a-f]{8}\.[^;]+; HttpOnly; Secure; SameSite=Lax; Path=\/; Max-Age=600$/);
    expect(setCookie).not.toContain(q.get('state')!);
    const flow = readFlow(key, setCookie.split(';')[0])!;
    expect(flow).toEqual({ state: q.get('state'), verifier: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), adminId: ADMIN.id, adminSession: hashToken(testAdminToken(ADMIN.id)), issuedAt: T0.getTime(), connectedAtMs: 0, updatedAtMs: 0 });
    expect(q.get('code_challenge')).toBe(createHash('sha256').update(flow.verifier).digest('base64url'));
    expect(fm.calls).toHaveLength(0);
  });

  it('every start has a new state and verifier', async () => {
    asAdmin();
    const a = await start();
    const b = await start();
    expect(a.authorize.searchParams.get('state')).not.toBe(b.authorize.searchParams.get('state'));
    expect(readFlow(key, a.cookie)!.verifier).not.toBe(readFlow(key, b.cookie)!.verifier);
  });

  it('a foreign or missing Origin: 303 to the fixed relative result=blocked, no cookie, nothing started', async () => {
    asAdmin();
    for (const origin of ['https://evil.example', null]) {
      const r = await post(connect.POST as AnyHandler, { origin });
      expect(r.status).toBe(303);
      expect(r.headers.get('location')).toBe('/admin/mail?result=blocked');
      expect(r.headers.get('set-cookie')).toBeNull();
    }
  });

  it('the flow cookie carries the row as it was (connected_at, updated_at)', async () => {
    const at = new Date(T0.getTime() - 60 * MIN);
    await seedConnected(db, key, { accessExpiresAt: T0, at });
    asAdmin();
    const s = await start();
    expect(readFlow(key, s.cookie)).toMatchObject({ connectedAtMs: at.getTime(), updatedAtMs: at.getTime() });
  });

  it('the redirect URI comes from AUTH_URL, never from the request host', async () => {
    asAdmin();
    const r = await post(connect.POST as AnyHandler, { url: 'https://evil.example/api/admin/mail/connect', headers: { host: 'evil.example', 'x-forwarded-host': 'evil.example' } });
    expect(new URL(r.headers.get('location')!).searchParams.get('redirect_uri')).toBe('https://dash.podu.dev/api/admin/mail/callback');
  });

  it('without MAIL_TOKEN_KEY (or with a bad one) or a Graph variable: 303 to result=config, no cookie', async () => {
    asAdmin();
    for (const [k, v] of [['MAIL_TOKEN_KEY', ''], ['MAIL_TOKEN_KEY', 'c2hvcnQ='], ['GRAPH_CLIENT_SECRET', '']]) {
      vi.stubEnv('MAIL_TOKEN_KEY', KEY_RAW);
      vi.stubEnv('GRAPH_CLIENT_SECRET', CONFIG.clientSecret);
      vi.stubEnv(k, v);
      const r = await post(connect.POST as AnyHandler);
      expect(r.status).toBe(303);
      expect(r.headers.get('location')).toBe(`${DASH}/admin/mail?result=config`);
      expect(r.headers.get('set-cookie')).toBeNull();
    }
  });

  it('without a valid AUTH_URL: 303 to the fixed relative result=config, no cookie, nothing from the request', async () => {
    asAdmin();
    for (const v of ['', 'not a url']) {
      vi.stubEnv('AUTH_URL', v);
      const r = await post(connect.POST as AnyHandler, { origin: DASH, url: `${DASH}/api/admin/mail/connect` });
      expect(r.status).toBe(303);
      expect(r.headers.get('location')).toBe('/admin/mail?result=config');
      expect(r.headers.get('set-cookie')).toBeNull();
    }
    // A non-http AUTH_URL has no usable origin, so the same-origin check already refuses the post.
    vi.stubEnv('AUTH_URL', 'ftp://dash.podu.dev');
    const r = await post(connect.POST as AnyHandler, { origin: DASH, url: `${DASH}/api/admin/mail/connect` });
    expect(r.status).toBe(303);
    expect(r.headers.get('location')).toBe('/admin/mail?result=blocked');
    expect(r.headers.get('set-cookie')).toBeNull();
  });
});

describe('GET /api/admin/mail/callback', () => {
  it('happy path: code exchanged with the PKCE verifier, mailbox checked, tokens sealed, audit without tokens, 303 connected', async () => {
    asAdmin();
    const s = await start();
    clock = new Date(T0.getTime() + MIN);
    const r = await finishWith(s);
    expect(resultOf(r)).toBe('connected');
    const [t] = fm.tokenCalls();
    const form = new URLSearchParams(t.body);
    const flow = readFlow(key, s.cookie)!;
    expect(Object.fromEntries(form)).toEqual({
      client_id: 'client-1',
      client_secret: 'SUPER-SECRET',
      scope: 'openid offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.Send https://graph.microsoft.com/Files.ReadWrite',
      grant_type: 'authorization_code',
      code: 'the-code',
      code_verifier: flow.verifier,
      redirect_uri: 'https://dash.podu.dev/api/admin/mail/callback',
    });
    expect(createHash('sha256').update(form.get('code_verifier')!).digest('base64url')).toBe(s.authorize.searchParams.get('code_challenge'));
    const me = fm.calls.find((c) => c.url === ME_URL)!;
    expect(me.headers.Authorization).toBe('Bearer at-1');
    const row = (await readConnection(db))!;
    expect(row).toMatchObject({ mailbox: 'hello@podu.dev', status: 'connected', connectedBy: ADMIN.id, connectedAt: clock, version: 1, lastErrorCode: null });
    expect(row.accessExpiresAt).toEqual(new Date(clock.getTime() + 3599 * 1000));
    expect(open('mail:refresh', row.refreshTokenEnc)).toBe('rt-1');
    expect(open('mail:access', row.accessTokenEnc)).toBe('at-1');
    expect(JSON.stringify(row)).not.toMatch(/"(rt|at)-1"/);
    const a = await audits('mail_connect');
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ userId: ADMIN.id, actor: '@boss', after: { mailbox: 'hello@podu.dev' } });
    expect(JSON.stringify(a)).not.toMatch(/rt-|at-|the-code/);
    expect((await getMailStatus(db)).state).toBe('connected');
    // The fake answers without a scope list: nothing is assumed granted.
    expect(row.grantedScopes).toBeNull();
  });

  it('stores the scopes Microsoft granted (sanitised), so later refreshes ask for exactly those', async () => {
    useMicrosoft({
      respond: (c) =>
        c.url === TOKEN_URL ? json({ token_type: 'Bearer', access_token: 'at-1', refresh_token: 'rt-1', expires_in: 3599, scope: 'Files.ReadWrite Mail.Send User.Read openid profile "x"' }) : undefined,
    });
    asAdmin();
    expect(resultOf(await finishWith(await start()))).toBe('connected');
    expect((await readConnection(db))!.grantedScopes).toBe('Files.ReadWrite Mail.Send User.Read openid profile');
  });

  it('accepts the mailbox by mail when the userPrincipalName differs, ignoring case', async () => {
    useMicrosoft({ me: { userPrincipalName: 'someone@tenant.example.com', mail: 'Hello@Podu.dev' } });
    asAdmin();
    expect(resultOf(await finishWith(await start()))).toBe('connected');
  });

  it('a reconnect replaces the tokens of a needs_reconnect row, bumps version, clears the error', async () => {
    await seedConnected(db, key, { accessExpiresAt: T0, version: 4, at: new Date(T0.getTime() - 60 * MIN) });
    await db.update(mailConnection).set({ status: 'needs_reconnect', lastErrorCode: 'invalid_grant', lastErrorAt: T0, lastOkAt: new Date(T0.getTime() - 90 * MIN), updatedAt: new Date(T0.getTime() - 30 * MIN) });
    asAdmin(OTHER_ADMIN);
    const s = await start();
    clock = new Date(T0.getTime() + MIN);
    expect(resultOf(await finishWith(s))).toBe('connected');
    // The old connection's send facts are cleared with the new connect.
    expect(await readConnection(db)).toMatchObject({ status: 'connected', version: 5, connectedBy: OTHER_ADMIN.id, lastErrorCode: null, lastErrorAt: null, lastOkAt: null });
    // And the same callback can't be replayed onto the new connection.
    clock = new Date(T0.getTime() + 2 * MIN);
    expect(resultOf(await finishWith(s))).toBe('expired');
    expect(fm.tokenCalls()).toHaveLength(1);
  });

  it('wrong mailbox: tokens discarded, nothing stored, audit mail_connect_refused, result wrong_mailbox', async () => {
    useMicrosoft({ me: { userPrincipalName: 'other@podu.dev', mail: 'other@podu.dev' } });
    asAdmin();
    expect(resultOf(await finishWith(await start()))).toBe('wrong_mailbox');
    expect(await readConnection(db)).toBeNull();
    const a = await audits('mail_connect_refused');
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ userId: ADMIN.id, after: { expected: 'hello@podu.dev', reason: 'wrong_mailbox' } });
    expect(JSON.stringify(a)).not.toMatch(/rt-|at-|other@/);
    expect(await audits('mail_connect')).toHaveLength(0);
  });

  it('wrong mailbox does not touch an existing connection', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(T0.getTime() + 30 * MIN), at: new Date(T0.getTime() - 60 * MIN) });
    const before = await readConnection(db);
    useMicrosoft({ me: { userPrincipalName: 'other@podu.dev', mail: null } });
    asAdmin();
    expect(resultOf(await finishWith(await start()))).toBe('wrong_mailbox');
    expect(await readConnection(db)).toEqual(before);
  });

  it('state mismatch: failed, no token request', async () => {
    asAdmin();
    const s = await start();
    // The cookie belongs to a sign-in whose state this callback doesn't carry: it is left alone.
    expect(resultOf(await finishWith(s, { state: 'x'.repeat(43) }), { kept: true })).toBe('failed');
    expect(resultOf(await finishWith(s, { state: '' }), { kept: true })).toBe('failed');
    expect(fm.calls).toHaveLength(0);
    expect(await readConnection(db)).toBeNull();
  });

  it('a state from another sign-in (cookie of flow A, state of flow B): failed', async () => {
    asAdmin();
    const a = await start();
    const b = await start();
    expect(resultOf(await finishWith({ cookie: a.cookie, authorize: b.authorize }), { kept: true })).toBe('failed');
    expect(fm.calls).toHaveLength(0);
  });

  it('a state mismatch logs one fixed line, with Microsoft\'s sanitised error code when there is one', async () => {
    asAdmin();
    const s = await start();
    await finishWith(s, { state: 'x'.repeat(43) });
    await get(callback.GET as AnyHandler, new URLSearchParams({ error: 'access_denied', state: 'y'.repeat(43) }).toString(), { cookie: s.cookie });
    await get(callback.GET as AnyHandler, new URLSearchParams({ error: 'bad <x>', state: 'y'.repeat(43) }).toString(), { cookie: s.cookie });
    expect(logged(spies[0])).toEqual(['Mail sign-in state mismatch', 'Mail sign-in state mismatch access_denied', 'Mail sign-in state mismatch http_error']);
  });

  it('a Disconnect landing during the token exchange wins: expired, the row stays disconnected, no mail_connect audit', async () => {
    await seedConnected(db, key, { accessExpiresAt: T0, at: new Date(T0.getTime() - 60 * MIN) });
    asAdmin();
    const s = await start();
    clock = new Date(T0.getTime() + MIN);
    // The replay check has passed; the admin's Disconnect (another tab) lands while Microsoft answers the exchange.
    useMicrosoft({ respond: async (c) => { if (c.url === TOKEN_URL) await disconnectMailbox(db, ADMIN, new Date(T0.getTime() + 30_000)); return undefined; } });
    expect(resultOf(await finishWith(s))).toBe('expired');
    expect(fm.tokenCalls()).toHaveLength(1);
    expect(await readConnection(db)).toMatchObject({ status: 'disconnected', refreshTokenEnc: null, accessTokenEnc: null });
    expect(await audits('mail_connect')).toHaveLength(0);
    expect(await audits('mail_disconnect')).toHaveLength(1);
  });

  it('first connect race: two sign-ins started with no row both finish at once; exactly one is saved', async () => {
    asAdmin();
    const a = await start();
    const b = await start();
    clock = new Date(T0.getTime() + MIN);
    const results = await Promise.all([finishWith(a), finishWith(b)].map(async (p) => resultOf(await p)));
    expect(results.sort()).toEqual(['connected', 'expired']);
    expect(await audits('mail_connect')).toHaveLength(1);
    expect((await readConnection(db))!).toMatchObject({ status: 'connected', version: 1 });
  });

  it('two tabs: the stale tab fails without clearing the cookie, the newer tab then connects with it', async () => {
    asAdmin();
    const older = await start();
    const newer = await start(); // the browser now holds only the newer cookie
    clock = new Date(T0.getTime() + MIN);
    // The older tab returns from Microsoft with its own state but the newer cookie.
    expect(resultOf(await finishWith({ cookie: newer.cookie, authorize: older.authorize }), { kept: true })).toBe('failed');
    expect(resultOf(await finishWith(newer))).toBe('connected');
    expect(fm.tokenCalls()).toHaveLength(1);
  });

  it('disconnect, then Connect Outlook 1 s later: connected (no time margin)', async () => {
    await seedConnected(db, key, { accessExpiresAt: T0, at: new Date(T0.getTime() - 60 * MIN) });
    asAdmin();
    expect((await post(disconnect.POST as AnyHandler, { json: true })).status).toBe(200);
    clock = new Date(T0.getTime() + 1000);
    const s = await start();
    clock = new Date(T0.getTime() + 30_000);
    expect(resultOf(await finishWith(s))).toBe('connected');
  });

  it('connect right after a connect: the flow started after it is fine, the replay of the first is not', async () => {
    asAdmin();
    const first = await start();
    clock = new Date(T0.getTime() + 1000);
    expect(resultOf(await finishWith(first))).toBe('connected');
    const second = await start(); // same instant as the connect
    clock = new Date(T0.getTime() + 2000);
    expect(resultOf(await finishWith(second))).toBe('connected');
    expect(resultOf(await finishWith(first))).toBe('expired');
  });

  it('a token refresh by a send during the sign-in does not refuse it', async () => {
    await seedConnected(db, key, { accessExpiresAt: T0, version: 3, at: new Date(T0.getTime() - 60 * MIN) });
    asAdmin();
    const s = await start();
    await db.update(mailConnection).set({ version: 4, accessExpiresAt: new Date(T0.getTime() + 60 * MIN) });
    clock = new Date(T0.getTime() + MIN);
    expect(resultOf(await finishWith(s))).toBe('connected');
  });

  it('cookie missing, tampered, sealed with another key, or for another admin: 404 like any admin route, nothing started', async () => {
    asAdmin();
    const s = await start();
    const state = s.authorize.searchParams.get('state')!;
    const q = new URLSearchParams({ code: 'the-code', state }).toString();
    await expectNotFound(await get(callback.GET as AnyHandler, q));
    const tampered = s.cookie.slice(0, -3) + (s.cookie.endsWith('AAA') ? 'BBB' : 'AAA');
    await expectNotFound(await get(callback.GET as AnyHandler, q, { cookie: tampered }));
    vi.stubEnv('MAIL_TOKEN_KEY', newKey().raw);
    await expectNotFound(await get(callback.GET as AnyHandler, q, { cookie: s.cookie }));
    vi.stubEnv('MAIL_TOKEN_KEY', KEY_RAW);
    asAdmin(OTHER_ADMIN);
    await expectNotFound(await get(callback.GET as AnyHandler, q, { cookie: s.cookie }));
    expect(fm.calls).toHaveLength(0);
    expect(await readConnection(db)).toBeNull();
    expect(await db.select().from(auditLog)).toHaveLength(0);
  });

  it('a flow over 10 minutes old: expired, no token request', async () => {
    asAdmin();
    const s = await start();
    clock = new Date(T0.getTime() + 10 * MIN + 1);
    expect(resultOf(await finishWith(s))).toBe('expired');
    expect(fm.calls).toHaveLength(0);
    expect(await readConnection(db)).toBeNull();
  });

  it('a cookie added by another host next to ours does not hide the real one', async () => {
    asAdmin();
    const s = await start();
    const r = await get(callback.GET as AnyHandler, new URLSearchParams({ code: 'the-code', state: s.authorize.searchParams.get('state')! }).toString(), { cookie: `__Host-podu_mail_oauth=forged; ${s.cookie}` });
    expect(resultOf(r)).toBe('connected');
  });

  it('replay: the same callback again after a connect is refused (no second token request)', async () => {
    asAdmin();
    const s = await start();
    clock = new Date(T0.getTime() + MIN);
    expect(resultOf(await finishWith(s))).toBe('connected');
    clock = new Date(T0.getTime() + 2 * MIN);
    expect(resultOf(await finishWith(s))).toBe('expired');
    expect(fm.tokenCalls()).toHaveLength(1);
    expect(await audits('mail_connect')).toHaveLength(1);
    expect((await readConnection(db))!.version).toBe(1);
  });

  it('replay: a flow started before a disconnect is refused after it', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(T0.getTime() + 30 * MIN), at: new Date(T0.getTime() - 60 * MIN) });
    asAdmin();
    const s = await start();
    clock = new Date(T0.getTime() + MIN);
    expect((await post(disconnect.POST as AnyHandler, { json: true })).status).toBe(200);
    // Disconnect clears the send facts but keeps connected_at; updated_at marks the disconnect.
    expect(await readConnection(db)).toMatchObject({ lastOkAt: null, lastErrorAt: null, lastErrorCode: null, connectedAt: new Date(T0.getTime() - 60 * MIN), updatedAt: clock });
    clock = new Date(T0.getTime() + 2 * MIN);
    expect(resultOf(await finishWith(s))).toBe('expired');
    expect(fm.calls).toHaveLength(0);
  });

  it.each([
    ['consent_required', 'setup'],
    ['invalid_scope', 'setup'],
    ['unauthorized_client', 'setup'],
    ['invalid_client', 'setup'],
    ['interaction_required', 'setup'],
    ['access_denied', 'denied'],
    ['temporarily_unavailable', 'denied'],
    ['bad code <x>', 'denied'],
  ])('Microsoft error=%s: result %s, the sanitised code logged with fixed text, no token request', async (error, result) => {
    asAdmin();
    const s = await start();
    const r = await get(callback.GET as AnyHandler, new URLSearchParams({ error, error_description: 'AADSTS65001 details SUPER-SECRET', state: s.authorize.searchParams.get('state')! }).toString(), { cookie: s.cookie });
    expect(resultOf(r)).toBe(result);
    expect(fm.calls).toHaveLength(0);
    const lines = logged(spies[0]);
    expect(lines).toEqual([`Mail sign-in refused by Microsoft: ${error.includes(' ') ? 'http_error' : error}`]);
  });

  it('Microsoft error parameter (the admin cancelled): denied, no token request', async () => {
    asAdmin();
    const s = await start();
    const r = await get(callback.GET as AnyHandler, new URLSearchParams({ error: 'access_denied', error_description: 'AADSTS65004 User declined', state: s.authorize.searchParams.get('state')! }).toString(), { cookie: s.cookie });
    expect(resultOf(r)).toBe('denied');
    expect(fm.calls).toHaveLength(0);
  });

  it.each([
    ['the code exchange fails', (c: { url: string }) => (c.url === TOKEN_URL ? json({ error: 'invalid_grant' }, 400) : undefined)],
    ['no refresh token comes back', (c: { url: string }) => (c.url === TOKEN_URL ? json({ access_token: 'at-1', expires_in: 3600 }) : undefined)],
    ['/me fails', (c: { url: string }) => (c.url === ME_URL ? json({ error: { code: 'x' } }, 500) : undefined)],
    ['the network fails', (c: { url: string }) => { if (c.url === TOKEN_URL) throw new TypeError('fetch failed the-code SUPER-SECRET'); return undefined; }],
  ])('%s: failed, nothing stored', async (_l, respond) => {
    useMicrosoft({ respond });
    asAdmin();
    expect(resultOf(await finishWith(await start()))).toBe('failed');
    expect(await readConnection(db)).toBeNull();
  });

  it('the key went missing between start and callback: the flow cannot be opened, so 404; no token request, nothing stored', async () => {
    asAdmin();
    const s = await start();
    vi.stubEnv('MAIL_TOKEN_KEY', '');
    await expectNotFound(await finishWith(s));
    expect(fm.calls).toHaveLength(0);
    expect(await readConnection(db)).toBeNull();
  });

  it('the Graph settings went missing between start and callback: config, no token request, nothing stored', async () => {
    asAdmin();
    const s = await start();
    vi.stubEnv('GRAPH_CLIENT_SECRET', '');
    expect(resultOf(await finishWith(s))).toBe('config');
    expect(fm.calls).toHaveLength(0);
    expect(await readConnection(db)).toBeNull();
  });

  it('the redirect never follows the request host or forwarded headers', async () => {
    asAdmin();
    const s = await start();
    const r = await get(callback.GET as AnyHandler, new URLSearchParams({ code: 'the-code', state: s.authorize.searchParams.get('state')! }).toString(), {
      cookie: s.cookie,
      url: 'https://evil.example/api/admin/mail/callback',
      headers: { host: 'evil.example', 'x-forwarded-host': 'evil.example', 'x-forwarded-proto': 'http', referer: 'https://evil.example/' },
    });
    expect(r.headers.get('location')).toBe(`${DASH}/admin/mail?result=connected`);
    // The redirect URI sent in the exchange is the AUTH_URL one too.
    expect(new URLSearchParams(fm.tokenCalls()[0].body).get('redirect_uri')).toBe(`${DASH}/api/admin/mail/callback`);
  });

  it('without a valid AUTH_URL: 303 to the fixed relative result=config, cookie cleared, no token request', async () => {
    asAdmin();
    const s = await start();
    vi.stubEnv('AUTH_URL', '');
    const r = await get(callback.GET as AnyHandler, `code=c&state=${s.authorize.searchParams.get('state')!}`, { cookie: s.cookie, url: 'https://evil.example/api/admin/mail/callback', headers: { host: 'evil.example' } });
    expect(r.status).toBe(303);
    expect(r.headers.get('location')).toBe('/admin/mail?result=config');
    expect(r.headers.get('set-cookie')).toMatch(/Max-Age=0$/);
    expect(fm.calls).toHaveLength(0);
  });

  it('a background needs_reconnect change during the sign-in does not turn the reconnect into a replay', async () => {
    await seedConnected(db, key, { accessExpiresAt: T0, version: 3, at: new Date(T0.getTime() - 60 * MIN) });
    asAdmin();
    const s = await start();
    expect(await markNeedsReconnect(db, 3, 'invalid_grant', new Date(T0.getTime() + 30_000))).toBe(true);
    clock = new Date(T0.getTime() + 60_000);
    expect(resultOf(await finishWith(s))).toBe('connected');
    expect(await readConnection(db)).toMatchObject({ status: 'connected', version: 5, lastErrorCode: null });
  });
});

describe("GET /api/admin/mail/callback: Microsoft's return is cross-site, so the SameSite=Strict admin cookie is not sent", () => {
  /** A real-looking admin session for ADMIN (12 h, made 5 minutes before T0), in the jar; returns its token. */
  async function liveSession(tag: string) {
    const token = createHash('sha256').update(`callback session ${tag}`).digest('base64url');
    const at = new Date(T0.getTime() - 5 * MIN);
    await db.insert(adminSessions).values({ tokenHash: hashToken(token), provider: 'github', providerAccountId: String(ADMIN.id), createdAt: at, lastSeenAt: at, expiresAt: new Date(at.getTime() + 12 * 60 * MIN) });
    setAdminCookie(token);
    return token;
  }
  const sessionRow = async (token: string) => (await db.select().from(adminSessions).where(eq(adminSessions.tokenHash, hashToken(token))))[0];

  it('the flow cookie carries the hash of the admin session that started it, never the token', async () => {
    asAdmin();
    const token = await liveSession('carries');
    const s = await start();
    const flow = readFlow(key, s.cookie)!;
    expect(flow.adminSession).toBe(hashToken(token));
    expect(s.cookie).not.toContain(token);
  });

  it('no admin cookie on the return, a valid flow cookie and session: connected, tokens saved, last_seen_at moves', async () => {
    asAdmin();
    const token = await liveSession('ok');
    const s = await start();
    expect((await sessionRow(token)).lastSeenAt).toEqual(T0);
    setAdminCookie(null);
    clock = new Date(T0.getTime() + 2 * MIN);
    expect(resultOf(await finishWith(s))).toBe('connected');
    expect(await readConnection(db)).toMatchObject({ status: 'connected', mailbox: CONFIG.mailbox });
    expect(await audits('mail_connect')).toHaveLength(1);
    expect((await sessionRow(token)).lastSeenAt).toEqual(clock);
  });

  it.each([
    ['deleted (signed out, or ended by the owner)', (t: string) => db.delete(adminSessions).where(eq(adminSessions.tokenHash, hashToken(t)))],
    ['past its 12 hours', (t: string) => db.update(adminSessions).set({ expiresAt: new Date(T0.getTime()) }).where(eq(adminSessions.tokenHash, hashToken(t)))],
    ['idle for 2 hours', (t: string) => db.update(adminSessions).set({ lastSeenAt: new Date(T0.getTime() + MIN - 2 * 60 * MIN) }).where(eq(adminSessions.tokenHash, hashToken(t)))],
  ])('the admin session sealed in the flow was %s: 404, no token request, nothing stored', async (_l, end) => {
    asAdmin();
    const token = await liveSession(`ended ${_l}`);
    const s = await start();
    setAdminCookie(null);
    await end(token);
    clock = new Date(T0.getTime() + MIN);
    await expectNotFound(await finishWith(s));
    expect(fm.calls).toHaveLength(0);
    expect(await readConnection(db)).toBeNull();
  });

  it('a flow cookie sealed for an admin session of another account (a GitLab sign-in of the same user): 404', async () => {
    asAdmin();
    const s = await start();
    setAdminCookie(null);
    // The same Podu user, now signed in through another account: the sealed session is not this sign-in's.
    h.session = { user: { ...ADMIN, provider: 'gitlab', providerAccountId: '777' } as typeof ADMIN };
    await expectNotFound(await finishWith(s));
    expect(fm.calls).toHaveLength(0);
  });

  it('a non-admin signed-in user presenting a flow cookie copied from an admin: 404', async () => {
    asAdmin();
    const s = await start();
    h.session = { user: { id: 99, login: 'plain' } };
    setAdminCookie(null);
    await expectNotFound(await finishWith(s));
    expect(fm.calls).toHaveLength(0);
    expect(await readConnection(db)).toBeNull();
  });

  it('the flow cookie of admin A used by a different admin B (with or without B\'s own admin cookie): 404', async () => {
    asAdmin();
    const s = await start();
    asAdmin(OTHER_ADMIN);
    await expectNotFound(await finishWith(s));
    setAdminCookie(null);
    await expectNotFound(await finishWith(s));
    expect(fm.calls).toHaveLength(0);
    expect(await readConnection(db)).toBeNull();
  });

  it('signed out on the return: 404 even with a valid flow cookie', async () => {
    asAdmin();
    const s = await start();
    h.session = null;
    setAdminCookie(null);
    await expectNotFound(await finishWith(s));
    expect(fm.calls).toHaveLength(0);
  });
});

describe('POST /api/admin/mail/test and /disconnect', () => {
  it('test: sends the fixed text to MAIL_ADMIN_TO only, From MAIL_FROM via /me/sendMail; 200 {ok, outcome}; audit mail_test', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(T0.getTime() + 30 * MIN) });
    asAdmin();
    const r = await post(testMail.POST as AnyHandler, { json: true });
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, outcome: 'sent' });
    const [s] = fm.sends();
    expect(fm.calls.map((c) => c.url)).toEqual([SEND_URL]);
    const m = JSON.parse(s.body!).message;
    expect(m.toRecipients).toEqual([{ emailAddress: { address: 'admin@podu.dev' } }]);
    expect(m.from).toEqual({ emailAddress: { address: 'noreply@podu.dev' } });
    expect(m.subject).toBe('Podu test mail');
    // The branded HTML version is what Graph sends.
    expect(m.body.contentType).toBe('HTML');
    expect(m.body.content).toContain('<h1');
    expect(m.body.content).toContain('Podu can send mail');
    const a = await audits('mail_test');
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ userId: ADMIN.id, after: { outcome: 'sent' } });
  });

  it('test ignores any address in the body', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(T0.getTime() + 30 * MIN) });
    asAdmin();
    const r = await (testMail.POST as AnyHandler)(
      new Request(`${DASH}/api/admin/mail/test`, { method: 'POST', headers: { origin: DASH, 'content-type': 'application/json' }, body: JSON.stringify({ to: 'evil@example.com' }) }),
      { params: Promise.resolve({}) },
    );
    expect(r.status).toBe(200);
    expect(JSON.parse(fm.sends()[0].body!).message.toRecipients).toEqual([{ emailAddress: { address: 'admin@podu.dev' } }]);
  });

  it.each([
    ['not connected', async () => {}, 'Mail is not connected. Connect Outlook first.', 'not_connected'],
    ['SendAs denied', async () => {
      await seedConnected(db, key, { accessExpiresAt: new Date(T0.getTime() + 30 * MIN) });
      useMicrosoft({ respond: (c) => (c.url === SEND_URL ? json({ error: { code: 'ErrorSendAsDenied' } }, 403) : undefined) });
    }, 'Exchange refused the From address. Exchange must allow sending from aliases: Set-OrganizationConfig -SendFromAliasEnabled $true', 'send_as_denied'],
    ['key missing', async () => { vi.stubEnv('MAIL_TOKEN_KEY', ''); }, 'MAIL_TOKEN_KEY is missing or invalid, so mail is off.', 'key_invalid'],
    ['Graph fails', async () => {
      await seedConnected(db, key, { accessExpiresAt: new Date(T0.getTime() + 30 * MIN) });
      useMicrosoft({ respond: (c) => (c.url === SEND_URL ? json({ error: { code: 'ErrorInternalServerError' } }, 500) : undefined) });
    }, 'The test mail was not sent. Check the status above and the server log.', 'failed'],
    ['not configured', async () => { vi.stubEnv('GRAPH_MAILBOX', ''); }, 'Mail is not configured (the GRAPH_* variables and MAIL_FROM).', 'not_configured'],
  ])('test when %s: 409 with a plain message, outcome audited', async (_l, setup, message, outcome) => {
    await setup();
    asAdmin();
    const r = await post(testMail.POST as AnyHandler, { json: true });
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: message });
    expect((await audits('mail_test'))[0].after).toEqual({ outcome });
  });

  it('test: a failing audit write after the mail went out still answers ok (logged by class only)', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(T0.getTime() + 30 * MIN) });
    await db.execute(sql.raw(`create function fail_mail_test() returns trigger language plpgsql as $$ begin raise exception 'boom'; end $$`));
    await db.execute(sql.raw(`create trigger fail_mail_test before insert on audit_log for each row when (new.action = 'mail_test') execute function fail_mail_test()`));
    try {
      asAdmin();
      const r = await post(testMail.POST as AnyHandler, { json: true });
      expect(r.status).toBe(200);
      expect(await r.json()).toEqual({ ok: true, outcome: 'sent' });
      expect(fm.sends()).toHaveLength(1);
      expect(logged(spies[0]).some((l) => /^Mail test not audited \w+$/.test(l))).toBe(true);
    } finally {
      await db.execute(sql.raw('drop trigger fail_mail_test on audit_log'));
      await db.execute(sql.raw('drop function fail_mail_test()'));
    }
  });

  it('test without MAIL_ADMIN_TO: 409, nothing sent', async () => {
    vi.stubEnv('MAIL_ADMIN_TO', '');
    asAdmin();
    const r = await post(testMail.POST as AnyHandler, { json: true });
    expect(r.status).toBe(409);
    expect(fm.calls).toHaveLength(0);
  });

  it.each([
    ['test', testMail.POST as AnyHandler],
    ['disconnect', disconnect.POST as AnyHandler],
  ])('%s: 403 for a foreign Origin or a non-JSON body', async (_l, handler) => {
    asAdmin();
    expect((await post(handler, { json: true, origin: 'https://evil.example' })).status).toBe(403);
    expect((await post(handler, { json: false })).status).toBe(403);
    expect(fm.calls).toHaveLength(0);
  });

  it('disconnect when nothing is connected: 409, no audit', async () => {
    asAdmin();
    const r = await post(disconnect.POST as AnyHandler, { json: true });
    expect(r.status).toBe(409);
    expect(await r.json()).toEqual({ error: 'Mail is not connected.' });
    await seedConnected(db, key, { accessExpiresAt: T0 });
    expect((await post(disconnect.POST as AnyHandler, { json: true })).status).toBe(200);
    expect((await post(disconnect.POST as AnyHandler, { json: true })).status).toBe(409);
    expect(await audits('mail_disconnect')).toHaveLength(1);
  });

  it('disconnect works without MAIL_TOKEN_KEY or Graph settings (clears stale sealed tokens)', async () => {
    await seedConnected(db, key, { accessExpiresAt: T0 });
    vi.stubEnv('MAIL_TOKEN_KEY', '');
    vi.stubEnv('GRAPH_CLIENT_SECRET', '');
    asAdmin();
    expect((await post(disconnect.POST as AnyHandler, { json: true })).status).toBe(200);
    expect(await readConnection(db)).toMatchObject({ status: 'disconnected', refreshTokenEnc: null, accessTokenEnc: null });
  });

  it('test outcome messages are all different', async () => {
    const texts = new Set<string>();
    for (const setup of [
      () => {},
      () => vi.stubEnv('MAIL_TOKEN_KEY', ''),
      () => vi.stubEnv('GRAPH_MAILBOX', ''),
    ]) {
      vi.stubEnv('MAIL_TOKEN_KEY', KEY_RAW);
      vi.stubEnv('GRAPH_MAILBOX', CONFIG.mailbox);
      setup();
      asAdmin();
      texts.add(((await (await post(testMail.POST as AnyHandler, { json: true })).json()) as { error: string }).error);
    }
    expect(texts.size).toBe(3);
  });

  it('disconnect: tokens dropped, status disconnected, version bumped, audit mail_disconnect; mail then sends nothing', async () => {
    await seedConnected(db, key, { accessExpiresAt: new Date(T0.getTime() + 30 * MIN), version: 3 });
    asAdmin();
    const r = await post(disconnect.POST as AnyHandler, { json: true });
    expect(await r.json()).toEqual({ ok: true });
    expect(await readConnection(db)).toMatchObject({ status: 'disconnected', refreshTokenEnc: null, accessTokenEnc: null, accessExpiresAt: null, version: 4, updatedAt: T0 });
    expect((await audits('mail_disconnect'))[0]).toMatchObject({ userId: ADMIN.id, after: { mailbox: 'hello@podu.dev' } });
    expect((await getMailStatus(db)).state).toBe('not_connected');
    const t = await post(testMail.POST as AnyHandler, { json: true });
    expect(t.status).toBe(409);
    expect(fm.calls).toHaveLength(0);
  });
});
