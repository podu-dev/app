import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { createTestDb } from '../helpers/db';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { pods, rateLimits, users } from '@/db/schema';
import type { Db } from '@/db/client';

const h = vi.hoisted(() => ({
  session: null as null | { user: { id: number; login: string } },
  deps: null as unknown,
  now: new Date('2027-03-01T10:00:00.000Z'),
  oauth: vi.fn(async () => new Response(null, { status: 302, headers: { Location: 'https://github.com/login/oauth/authorize' } })),
}));
vi.mock('@/auth', () => ({ auth: async () => (await import('../helpers/session')).withSignIn(h.session), signOut: vi.fn(), handlers: { GET: h.oauth, POST: h.oauth } }));
vi.mock('@/lib/deps', () => ({ getDeps: () => h.deps }));
vi.mock('@/lib/security/recaptcha', () => ({
  verifyRecaptcha: vi.fn(async () => ({ ok: true, score: 0.9 })),
  verifyRecaptchaV2: vi.fn(async () => ({ ok: true })),
}));

import { GET as AUTH_GET, POST as AUTH_POST } from '@/app/api/auth/[...nextauth]/route';
import { POST as CHECK } from '@/app/api/check/route';
import { GET as POD_GET, PATCH as POD_PATCH, DELETE as POD_DELETE } from '@/app/api/pods/[name]/route';
import { POST as CLAIM } from '@/app/api/pods/route';
import { POST as SHARED_ADD } from '@/app/api/pods/[name]/shared-txt/route';
import { DELETE as SHARED_DELETE } from '@/app/api/pods/[name]/shared-txt/[id]/route';
import { POST as NAME_REQUEST } from '@/app/api/name-requests/route';
import { POST as NS_REQUEST } from '@/app/api/ns-requests/route';
import { POST as MX_REQUEST } from '@/app/api/mx-requests/route';
import { POST as REPORT } from '@/app/api/reports/route';
import { verifyRecaptcha } from '@/lib/security/recaptcha';

const ORIGIN = 'http://localhost:3000';
let db: Db;
let uid = 91_000;

const at = (iso: string) => {
  h.now = new Date(iso);
};
async function login() {
  const id = ++uid;
  await db.insert(users).values({ id, login: `lim${id}`, ghCreatedAt: new Date('2020-01-01') });
  h.session = { user: { id, login: `lim${id}` } };
  return id;
}
const expect429 = async (r: Response, error: string, retryAfter: string) => {
  expect(r.status).toBe(429);
  expect(await r.json()).toEqual({ error });
  expect(r.headers.get('Retry-After')).toBe(retryAfter);
  expect(r.headers.get('Cache-Control')).toBe('no-store');
};

beforeAll(async () => {
  db = await createTestDb();
  h.deps = { db, dns: new FakeDnsProvider(), now: () => h.now, isUnsafeTarget: async () => false };
});
beforeEach(() => {
  h.session = null;
  h.oauth.mockClear();
  vi.mocked(verifyRecaptcha).mockClear();
  delete process.env.AUTH_URL;
});
afterEach(() => {
  delete process.env.PUBLIC_SITE_URL;
});

describe('auth start (signin / callback): 20 per minute and 100 per hour per IP', () => {
  const AUTH_429 = 'Too many sign-in attempts. Wait a minute and try again.';
  const signin = (ip: string) =>
    AUTH_POST(new NextRequest(`${ORIGIN}/api/auth/signin/github`, { method: 'POST', headers: { 'x-forwarded-for': ip, 'content-type': 'application/x-www-form-urlencoded' }, body: 'csrfToken=x' }));
  const callback = (ip: string) => AUTH_GET(new NextRequest(`${ORIGIN}/api/auth/callback/github?code=c&state=s`, { headers: { 'x-forwarded-for': ip } }));

  it('signin and callback share one bucket; the 21st in a minute is 429 with Retry-After and never reaches Auth.js', async () => {
    at('2027-03-01T10:00:15.000Z');
    for (let i = 0; i < 10; i++) {
      expect((await signin('203.0.113.60')).status).toBe(302);
      expect((await callback('203.0.113.60')).status).toBe(302);
    }
    expect(h.oauth).toHaveBeenCalledTimes(20);
    await expect429(await callback('203.0.113.60'), AUTH_429, '45');
    await expect429(await signin('203.0.113.60'), AUTH_429, '45');
    expect(h.oauth).toHaveBeenCalledTimes(20);
    // Another address signs in as normal.
    expect((await callback('203.0.113.61')).status).toBe(302);
  });

  it('the 101st in an hour is 429 even when each minute stays under 20', async () => {
    for (let m = 0; m < 5; m++) {
      at(`2027-03-01T11:0${m}:10.000Z`);
      for (let i = 0; i < 20; i++) expect((await callback('203.0.113.62')).status).toBe(302);
    }
    at('2027-03-01T11:30:00.000Z');
    await expect429(await callback('203.0.113.62'), AUTH_429, '1800');
  });

  it('session, csrf, providers and signout are never limited (no rate-limit rows)', async () => {
    at('2027-03-01T12:00:00.000Z');
    const before = (await db.select().from(rateLimits)).length;
    for (let i = 0; i < 25; i++) {
      for (const p of ['session', 'csrf', 'providers']) {
        expect((await AUTH_GET(new NextRequest(`${ORIGIN}/api/auth/${p}`, { headers: { 'x-forwarded-for': '203.0.113.63' } }))).status).toBe(302);
      }
      expect((await AUTH_POST(new NextRequest(`${ORIGIN}/api/auth/signout`, { method: 'POST', headers: { 'x-forwarded-for': '203.0.113.63' } }))).status).toBe(302);
    }
    expect((await db.select().from(rateLimits)).length).toBe(before);
  });

  it('path spellings Auth.js still reads as signin/callback (extra slashes, trailing slash) share the same bucket', async () => {
    at('2027-03-01T13:00:15.000Z');
    const ip = '203.0.113.64';
    const paths = ['/api/auth//callback/github', '/api/auth///signin/github', '/api/auth/callback//github', '/api/auth/callback/github/'];
    for (let i = 0; i < 5; i++) {
      for (const p of paths) expect((await AUTH_GET(new NextRequest(`${ORIGIN}${p}?code=c&state=s`, { headers: { 'x-forwarded-for': ip } }))).status).toBe(302);
    }
    await expect429(await AUTH_GET(new NextRequest(`${ORIGIN}/api/auth//callback/github?code=c&state=s`, { headers: { 'x-forwarded-for': ip } })), AUTH_429, '45');
  });

  it('stores only hashed keys', async () => {
    for (const r of (await db.select().from(rateLimits)).filter((x) => x.bucket.startsWith('auth:'))) {
      expect(r.key).toMatch(/^[0-9a-f]{32}$/);
    }
  });
});

describe('GET /api/pods/[name]: owner only, 30 per minute and 300 per hour per user', () => {
  const one = () => POD_GET(new Request(`${ORIGIN}/api/pods/nopod`), { params: Promise.resolve({ name: 'nopod' }) });
  it('signed out: 401 and nothing is counted', async () => {
    const before = (await db.select().from(rateLimits)).length;
    expect((await one()).status).toBe(401);
    expect((await db.select().from(rateLimits)).length).toBe(before);
  });
  it('the 31st read in a minute is 429 with Retry-After; another user is unaffected', async () => {
    at('2027-03-02T10:00:20.000Z');
    await login();
    for (let i = 0; i < 30; i++) expect((await one()).status).toBe(404);
    await expect429(await one(), 'Too many requests. Wait a minute and try again.', '40');
    await login();
    expect((await one()).status).toBe(404);
  });
});

describe('/api/check: a 429 keeps the CORS headers for the public site', () => {
  it('Allow-Origin and Expose-Headers: Retry-After on the 61st check', async () => {
    vi.stubEnv('TURNSTILE_SECRET', '');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const check = () =>
      CHECK(
        new Request(`${ORIGIN}/api/check`, {
          method: 'POST',
          headers: { 'x-forwarded-for': '203.0.113.80', origin: 'https://www.podu.dev', 'content-type': 'application/json' },
          body: JSON.stringify({ name: 'freename' }),
        }),
      );
    for (let i = 0; i < 60; i++) {
      at(new Date(Date.parse('2027-03-03T10:00:00.000Z') + Math.floor(i / 10) * 10_000).toISOString());
      expect((await check()).status).toBe(200);
    }
    at('2027-03-03T10:00:55.000Z');
    const r = await check();
    vi.unstubAllEnvs();
    warn.mockRestore();
    await expect429(r, 'Too many checks. Wait a minute and try again.', '5');
    expect(r.headers.get('access-control-allow-origin')).toBe('https://www.podu.dev');
    expect(r.headers.get('access-control-expose-headers')).toBe('Retry-After');
  });
});

describe('POST /api/reports', () => {
  const report = (ip: string, body: unknown) =>
    REPORT(new Request(`${ORIGIN}/api/reports`, { method: 'POST', headers: { 'x-forwarded-for': ip, origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(body) }));
  const good = (podName: string) => ({ podName, reason: 'spam', details: 'Sends spam from this pod.', recaptchaToken: 'tok' });

  it('10 attempts per minute per IP before reCAPTCHA is asked; the 11th is 429 with Retry-After', async () => {
    at('2027-03-04T10:00:30.000Z');
    for (let i = 0; i < 10; i++) expect((await report('203.0.113.90', { bad: true })).status).toBe(400);
    await expect429(await report('203.0.113.90', good('limited')), 'Too many requests. Wait a minute and try again.', '30');
    expect(verifyRecaptcha).not.toHaveBeenCalled();
  });

  it('the service limit (5 reports per hour per IP) answers 429 with Retry-After too', async () => {
    at('2027-03-04T11:10:00.000Z');
    for (let i = 0; i < 5; i++) expect((await report('203.0.113.91', good(`rl-${i}`))).status).toBe(201);
    await expect429(await report('203.0.113.91', good('rl-5')), "You've sent several reports in the last hour. Try again later or email abuse@podu.dev.", '3000');
  });
});

describe('signed-in writes: 20 per minute and 120 per hour per user, one bucket for all of them', () => {
  const USER_429 = 'Too many requests. Wait a minute and try again.';
  const send = (method: string, path: string, body?: unknown) =>
    new Request(ORIGIN + path, { method, headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  const ctx = <P>(p: P) => ({ params: Promise.resolve(p) });
  const routes: [string, () => Promise<Response>][] = [
    ['POST /api/pods', () => CLAIM(send('POST', '/api/pods', {}))],
    ['PATCH /api/pods/[name]', () => POD_PATCH(send('PATCH', '/api/pods/nopod', {}), ctx({ name: 'nopod' }))],
    ['DELETE /api/pods/[name]', () => POD_DELETE(send('DELETE', '/api/pods/nopod'), ctx({ name: 'nopod' }))],
    ['POST /api/pods/[name]/shared-txt', () => SHARED_ADD(send('POST', '/api/pods/nopod/shared-txt', {}), ctx({ name: 'nopod' }))],
    ['DELETE /api/pods/[name]/shared-txt/[id]', () => SHARED_DELETE(send('DELETE', '/api/pods/nopod/shared-txt/1'), ctx({ name: 'nopod', id: '1' }))],
    ['POST /api/name-requests', () => NAME_REQUEST(send('POST', '/api/name-requests', {}))],
    ['POST /api/ns-requests', () => NS_REQUEST(send('POST', '/api/ns-requests', {}))],
    ['POST /api/mx-requests', () => MX_REQUEST(send('POST', '/api/mx-requests', {}))],
  ];

  it.each(routes)('%s: the 21st in a minute is 429 with Retry-After', async (_label, call) => {
    at('2027-03-05T10:00:10.000Z');
    await login();
    for (let i = 0; i < 20; i++) expect((await call()).status).not.toBe(429);
    await expect429(await call(), USER_429, '50');
  });

  it('the bucket is shared across routes and per user, not per IP', async () => {
    at('2027-03-05T11:00:00.000Z');
    await login();
    for (let i = 0; i < 20; i++) expect((await routes[i % routes.length][1]()).status).not.toBe(429);
    await expect429(await routes[0][1](), USER_429, '60');
    await login();
    expect((await routes[0][1]()).status).toBe(400);
  });

  it('the 121st in an hour is 429', async () => {
    await login();
    for (let m = 0; m < 6; m++) {
      at(`2027-03-05T12:0${m}:00.000Z`);
      for (let i = 0; i < 20; i++) expect((await routes[7][1]()).status).not.toBe(429);
    }
    at('2027-03-05T12:15:00.000Z');
    await expect429(await routes[7][1](), USER_429, '2700');
  });

  it('the hourly change limit (service) answers 429 with Retry-After too', async () => {
    at('2027-03-05T13:00:00.000Z');
    const id = await login();
    await db.insert(pods).values({ name: `lp${id}`, userId: id, host: 'vercel', records: { '@': { CNAME: 'cname.vercel-dns.com' } }, status: 'active' });
    const { auditLog } = await import('@/db/schema');
    await db.insert(auditLog).values(Array.from({ length: 10 }, () => ({ userId: id, actor: `@lim${id}`, action: 'update', createdAt: new Date('2027-03-05T12:20:00.000Z') })));
    const r = await POD_PATCH(send('PATCH', `/api/pods/lp${id}`, { host: 'vercel', target: 'cname.vercel-dns.com' }), ctx({ name: `lp${id}` }));
    await expect429(r, 'Too many changes in the last hour. Try again at 13:20 UTC.', '1200');
  });
});
