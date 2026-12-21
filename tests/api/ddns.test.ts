/**
 * The automatic IP update routes: /api/ddns (token in the query), /nic/update (DynDNS2 with Basic auth) and the owner's
 * POST/DELETE /api/pods/<name>/ddns. Plain text 200 answers for routers, 401 with a Basic challenge only when no
 * credentials were sent, nothing secret in any log line.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { podDdnsTokens, pods, users } from '@/db/schema';
import type { Db } from '@/db/client';
import { claimPod, updatePod } from '@/lib/pods/service';
import { createDdnsToken } from '@/lib/pods/ddns';

const h = vi.hoisted(() => ({
  session: null as null | { user: { id: number; login: string } },
  deps: null as unknown,
  now: new Date('2027-03-10T10:00:00.000Z'),
  recaptcha: { ok: true, score: 0.9 } as { ok: boolean; score: number; lowScore?: true },
}));
vi.mock('@/auth', () => ({ auth: async () => (await import('../helpers/session')).withSignIn(h.session) }));
vi.mock('@/lib/deps', () => ({ getDeps: () => h.deps }));
vi.mock('@/lib/security/recaptcha', () => ({ verifyRecaptcha: vi.fn(async () => h.recaptcha), verifyRecaptchaV2: vi.fn(async () => ({ ok: true })) }));

import { GET as simpleGet, POST as simplePost } from '@/app/api/ddns/route';
import { GET as nicGet } from '@/app/nic/update/route';
import { DELETE as ownerDelete, POST as ownerPost } from '@/app/api/pods/[name]/ddns/route';
import { verifyRecaptcha } from '@/lib/security/recaptcha';

const ORIGIN = 'http://localhost:3000';
const DAY = 86_400_000;
let db: Db;
let dns: FakeDnsProvider;
let uid = 64_000;
let seq = 0;
let ipSeq = 0;

beforeAll(async () => {
  db = await createTestDb();
  dns = new FakeDnsProvider();
  h.deps = { db, dns, now: () => h.now };
});
const logs: unknown[][] = [];
beforeEach(() => {
  h.session = null;
  h.recaptcha = { ok: true, score: 0.9 };
  delete process.env.AUTH_URL;
  for (const k of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation((...a: unknown[]) => void logs.push(a));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function home(ip = '8.8.4.10') {
  const id = ++uid;
  const user = { id, login: `rt${id}` };
  await db.insert(users).values({ id, login: user.login, ghCreatedAt: new Date(h.now.getTime() - 400 * DAY) });
  const name = `lab${++seq}`;
  await claimPod(h.deps as never, user, { name });
  await updatePod(h.deps as never, user, name, { host: 'server', target: ip });
  const t = await createDdnsToken(h.deps as never, user, name);
  if (!t.ok) throw new Error(t.error);
  return { user, name, token: t.token };
}
// Each call from its own address, so the per-address limit doesn't mix tests.
const caller = () => `9.9.${Math.floor(++ipSeq / 250)}.${(ipSeq % 250) + 1}`;
const basic = (user: string, pass: string) => `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
const nic = (query: string, headers: Record<string, string> = {}) =>
  nicGet(new Request(`${ORIGIN}/nic/update?${query}`, { headers: { 'x-real-ip': caller(), ...headers } }));
const simple = (query: string, ip = caller(), method: 'GET' | 'POST' = 'GET', headers: Record<string, string> = {}) =>
  (method === 'GET' ? simpleGet : simplePost)(new Request(`${ORIGIN}/api/ddns?${query}`, { method, headers: { 'x-real-ip': ip, ...headers } }));
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const text = async (r: Response) => ({ status: r.status, type: r.headers.get('content-type'), body: await r.text() });

describe('GET/POST /api/ddns', () => {
  it('good with the caller’s address, then nochg; text/plain 200, no-store', async () => {
    const { token, name } = await home();
    const r = await simple(`token=${token}`, '8.8.4.33');
    expect(await text(r)).toEqual({ status: 200, type: 'text/plain; charset=utf-8', body: 'good 8.8.4.33' });
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(dns.sets.find((s) => s.relativeName === name && s.type === 'A')?.values).toEqual(['8.8.4.33']);
    expect((await text(await simple(`token=${token}`, '8.8.4.33', 'POST'))).body).toBe('nochg 8.8.4.33');
  });

  it('ip= sets another address; a private one answers badip', async () => {
    const { token } = await home();
    expect((await text(await simple(`token=${token}&ip=8.8.4.44`))).body).toBe('good 8.8.4.44');
    const bad = await text(await simple(`token=${token}&ip=192.168.0.2`));
    expect(bad.status).toBe(200);
    expect(bad.body).toMatch(/^badip /);
  });

  it('no token or a wrong one: badauth with 200 (no session, no Origin needed)', async () => {
    expect(await text(await simple(''))).toMatchObject({ status: 200, body: 'badauth' });
    expect(await text(await simple('token=podu_ddns_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'))).toMatchObject({ status: 200, body: 'badauth' });
  });

  it('an IPv6 caller without ip gets the IPv4-only answer', async () => {
    const { token } = await home();
    const r = await text(await simple(`token=${token}`, '2001:db8::5'));
    expect(r.body).toMatch(/^badip IPv4 only/);
  });

  it('Authorization: Bearer <token> works without a token in the query, GET and POST', async () => {
    const { token } = await home();
    expect((await text(await simple('ip=8.8.4.34', caller(), 'GET', bearer(token)))).body).toBe('good 8.8.4.34');
    expect((await text(await simple('ip=8.8.4.34', caller(), 'POST', { authorization: `bearer  ${token} ` }))).body).toBe('nochg 8.8.4.34');
  });

  it('a wrong Bearer token: badauth with 200', async () => {
    await home();
    expect(await text(await simple('ip=8.8.4.35', caller(), 'GET', bearer('podu_ddns_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')))).toMatchObject({ status: 200, body: 'badauth' });
    expect(await text(await simple('', caller(), 'GET', { authorization: 'Bearer' }))).toMatchObject({ status: 200, body: 'badauth' });
  });

  it('header and query both given: the header wins', async () => {
    const a = await home('8.8.4.36');
    const b = await home('8.8.4.37');
    // Right header, wrong query: good, on the header's pod.
    expect((await text(await simple(`token=${b.token}&ip=8.8.4.38`, caller(), 'GET', bearer(a.token)))).body).toBe('good 8.8.4.38');
    expect(dns.sets.find((x) => x.relativeName === a.name && x.type === 'A')?.values).toEqual(['8.8.4.38']);
    expect(dns.sets.find((x) => x.relativeName === b.name && x.type === 'A')?.values).toEqual(['8.8.4.37']);
    // Wrong header, right query: badauth.
    expect((await text(await simple(`token=${b.token}&ip=8.8.4.39`, caller(), 'GET', bearer('nope')))).body).toBe('badauth');
  });

  it('a Bearer token is never logged, also on an unexpected error', async () => {
    const { token } = await home();
    const real = h.deps;
    h.deps = { ...(real as object), db: new Proxy({}, { get: () => () => { throw new TypeError(`boom ${token}`); } }) };
    try {
      expect(await text(await simple('ip=8.8.4.78', caller(), 'GET', bearer(token)))).toMatchObject({ status: 200, body: '911' });
    } finally {
      h.deps = real;
    }
    expect((await text(await simple('ip=8.8.4.79', caller(), 'GET', bearer(token)))).body).toBe('good 8.8.4.79');
    const all = JSON.stringify(logs);
    expect(all).toContain('TypeError');
    expect(all).not.toContain(token);
    expect(all).not.toContain('Bearer');
  });

  it('per address: 30 calls a minute, then abuse with Retry-After', async () => {
    const ip = '8.8.4.76';
    for (let i = 0; i < 30; i++) expect((await text(await simple('token=x', ip))).body).toBe('badauth');
    const r = await simple('token=x', ip);
    expect(await r.text()).toMatch(/^abuse/);
    expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0);
  });
});

describe('GET /nic/update (DynDNS2)', () => {
  it('good with Basic auth (user = pod name or full address), myip honoured', async () => {
    const { token, name } = await home();
    expect((await text(await nic(`hostname=${name}.podu.dev&myip=8.8.4.55`, { authorization: basic(name, token) }))).body).toBe('good 8.8.4.55');
    expect((await text(await nic(`hostname=${name}.podu.dev&myip=8.8.4.55`, { authorization: basic(`${name}.podu.dev`, token) }))).body).toBe('nochg 8.8.4.55');
  });

  it('no credentials at all: 401 with WWW-Authenticate Basic realm="podu"', async () => {
    const r = await nic('hostname=x.podu.dev');
    expect(r.status).toBe(401);
    expect(r.headers.get('www-authenticate')).toBe('Basic realm="podu"');
    expect(await r.text()).toBe('badauth');
  });

  it('broken credentials, a wrong token, another pod’s token: badauth with 200', async () => {
    const a = await home();
    const b = await home();
    expect(await text(await nic(`hostname=${a.name}.podu.dev`, { authorization: 'Bearer zzz' }))).toMatchObject({ status: 200, body: 'badauth' });
    expect(await text(await nic(`hostname=${a.name}.podu.dev`, { authorization: basic(a.name, 'wrong') }))).toMatchObject({ status: 200, body: 'badauth' });
    expect((await text(await nic(`hostname=${a.name}.podu.dev`, { authorization: basic(a.name, b.token) }))).body).toBe('badauth');
    expect((await text(await nic(`hostname=${a.name}.podu.dev`, { authorization: basic(b.name, b.token) }))).body).toBe('badauth');
  });

  it('notfqdn for a missing or foreign hostname, numhost for more than one', async () => {
    const { token, name } = await home();
    const auth = { authorization: basic(name, token) };
    expect((await text(await nic('', auth))).body).toBe('notfqdn');
    expect((await text(await nic(`hostname=${name}.example.com`, auth))).body).toBe('notfqdn');
    expect((await text(await nic('hostname=podu.dev', auth))).body).toBe('notfqdn');
    expect((await text(await nic(`hostname=a.${name}.podu.dev`, auth))).body).toBe('notfqdn');
    expect((await text(await nic(`hostname=${name}.podu.dev,${name}.podu.dev`, auth))).body).toMatch(/^numhost/);
  });

  it('a pod taken down after the token was made: badauth', async () => {
    const { token, name } = await home();
    await db.update(pods).set({ status: 'suspended' }).where(eq(pods.name, name));
    expect((await text(await nic(`hostname=${name}.podu.dev&myip=8.8.4.66`, { authorization: basic(name, token) }))).body).toBe('badauth');
  });

  it('an unexpected error answers 911 and logs the class only: never the token, query or header', async () => {
    const { token, name } = await home();
    const real = h.deps;
    h.deps = { ...(real as object), db: new Proxy({}, { get: () => () => { throw new TypeError(`boom ${token}`); } }) };
    try {
      const r = await text(await nic(`hostname=${name}.podu.dev&myip=8.8.4.77`, { authorization: basic(name, token) }));
      expect(r).toMatchObject({ status: 200, body: '911' });
    } finally {
      h.deps = real;
    }
    const all = JSON.stringify(logs);
    expect(all).toContain('TypeError');
    expect(all).not.toContain(token);
    expect(all).not.toContain('myip');
    expect(all).not.toContain('Basic');
  });
});

describe('POST/DELETE /api/pods/<name>/ddns, by the pod owner', () => {
  const post = (name: string, body: unknown, origin: string | null = ORIGIN) =>
    ownerPost(new Request(`${ORIGIN}/api/pods/${name}/ddns`, { method: 'POST', headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) }, body: JSON.stringify(body) }), {
      params: Promise.resolve({ name }),
    });
  const del = (name: string, origin: string | null = ORIGIN) =>
    ownerDelete(new Request(`${ORIGIN}/api/pods/${name}/ddns`, { method: 'DELETE', headers: origin ? { origin } : {} }), { params: Promise.resolve({ name }) });

  it('401 signed out; 403 cross-site; 404 for another user’s pod', async () => {
    const { name, user } = await home();
    expect((await post(name, { recaptchaToken: 't' })).status).toBe(401);
    h.session = { user };
    expect((await post(name, { recaptchaToken: 't' }, 'https://evil.example')).status).toBe(403);
    expect((await del(name, null)).status).toBe(403);
    const other = await home();
    expect((await post(other.name, { recaptchaToken: 't' })).status).toBe(404);
    expect((await del(other.name)).status).toBe(404);
  });

  it('reCAPTCHA: no token is refused; a low score asks for the v2 checkbox', async () => {
    const { name, user } = await home();
    h.session = { user };
    vi.stubEnv('AUTH_SECRET', 'test-auth-secret');
    expect((await post(name, {})).status).toBe(400);
    h.recaptcha = { ok: false, score: 0.1, lowScore: true };
    const r = await post(name, { recaptchaToken: 't' });
    expect(r.status).toBe(400);
    expect(await r.json()).toMatchObject({ challenge: 'v2' });
    expect(vi.mocked(verifyRecaptcha).mock.calls.at(-1)?.[3]).toBe('ddns_token');
  });

  it('201 {token} once with no-store, the old token stops working; DELETE turns it off', async () => {
    const { name, user, token: old } = await home();
    h.session = { user };
    const r = await post(name, { recaptchaToken: 't' });
    expect(r.status).toBe(201);
    expect(r.headers.get('cache-control')).toBe('no-store');
    const { token } = (await r.json()) as { token: string };
    expect(token).toMatch(/^podu_ddns_[0-9A-Za-z]{32}$/);
    expect((await text(await simple(`token=${old}&ip=8.8.4.90`))).body).toBe('badauth');
    expect((await text(await simple(`token=${token}&ip=8.8.4.90`))).body).toBe('good 8.8.4.90');
    expect((await del(name)).status).toBe(200);
    const [p] = await db.select().from(pods).where(eq(pods.name, name));
    expect(await db.select().from(podDdnsTokens).where(eq(podDdnsTokens.podId, p.id))).toEqual([]);
    expect(JSON.stringify(logs)).not.toContain(token);
  });

  it('two A records: refused with the reason', async () => {
    const id = ++uid;
    const user = { id, login: `rt${id}` };
    await db.insert(users).values({ id, login: user.login, ghCreatedAt: new Date(h.now.getTime() - 400 * DAY) });
    await claimPod(h.deps as never, user, { name: 'twoaddr' });
    await updatePod(h.deps as never, user, 'twoaddr', { host: 'server', target: '8.8.4.1, 8.8.4.2' });
    h.session = { user };
    const r = await post('twoaddr', { recaptchaToken: 't' });
    expect(r.status).toBe(409);
    expect((await r.json()).error).toMatch(/exactly one A record/);
  });
});
