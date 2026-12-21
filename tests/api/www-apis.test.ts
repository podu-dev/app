import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { createTestDb } from '../helpers/db';
import { fakeSiteverify, TURNSTILE_FAIL_SECRET, TURNSTILE_PASS_SECRET, TURNSTILE_SPENT_SECRET } from '../helpers/turnstile';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { pods, users } from '@/db/schema';
import type { Db } from '@/db/client';

const h = vi.hoisted(() => ({ deps: null as unknown, now: new Date('2027-02-10T10:00:00.000Z') }));
vi.mock('@/auth', () => ({ auth: async () => null }));
vi.mock('@/lib/deps', () => ({ getDeps: () => h.deps }));

import * as CHECK from '@/app/api/check/route';
import * as LOOKUP from '@/app/api/lookup/route';

const DASH = 'https://dash.podu.dev';
const WWW = 'https://www.podu.dev';
const ROUTES = { check: CHECK, lookup: LOOKUP } as const;
type Api = keyof typeof ROUTES;
let db: Db;
let ipN = 1;
/** A fresh client address per test, so limits never leak between tests. */
const freshIp = () => `198.51.100.${ipN++}`;

type Opts = { origin?: string | null; ip?: string; type?: string | null; body?: unknown; raw?: string };
function post(api: Api, o: Opts = {}) {
  const headers: Record<string, string> = { 'x-forwarded-for': o.ip ?? freshIp() };
  if (o.origin !== null) headers.origin = o.origin ?? WWW;
  if (o.type !== null) headers['content-type'] = o.type ?? 'application/json';
  const body = o.raw ?? JSON.stringify(o.body ?? { name: 'freename', token: 'tok' });
  return ROUTES[api].POST(new Request(`${DASH}/api/${api}`, { method: 'POST', headers, body }));
}
const pass = (action: Api, extra: { hostname?: string; challengeTs?: string } = {}) =>
  fakeSiteverify({ action, challengeTs: h.now.toISOString(), ...extra });

beforeAll(async () => {
  db = await createTestDb();
  h.deps = { db, dns: new FakeDnsProvider(), now: () => h.now };
  await db.insert(users).values({ id: 71, login: 'zed', ghCreatedAt: new Date('2020-01-01'), email: 'zed@example.com' });
  await db.insert(pods).values({ name: 'readme', userId: 71, host: 'vercel', records: { '@': { CNAME: 'cname.vercel-dns.com' } }, status: 'active' });
});
beforeEach(() => {
  vi.stubEnv('TURNSTILE_SECRET', TURNSTILE_PASS_SECRET);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(['check', 'lookup'] as const)('POST /api/%s with Turnstile', (api) => {
  it('200 with the always-pass secret, the right hostname and action; no-store; CORS for www without credentials', async () => {
    const f = pass(api);
    vi.stubGlobal('fetch', f);
    const ip = freshIp();
    const r = await post(api, { ip, body: { name: 'freename', token: 'tok-123' } });
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.headers.get('access-control-allow-origin')).toBe(WWW);
    expect(r.headers.get('access-control-expose-headers')).toBe('Retry-After');
    expect(r.headers.get('vary')).toContain('Origin');
    expect(r.headers.get('access-control-allow-credentials')).toBeNull();
    expect(f).toHaveBeenCalledTimes(1);
    const form = new URLSearchParams(String((f.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(form.get('response')).toBe('tok-123');
    expect(form.get('remoteip')).toBe(ip);
  });

  it('403 for the always-fail and already-spent secrets', async () => {
    for (const secret of [TURNSTILE_FAIL_SECRET, TURNSTILE_SPENT_SECRET]) {
      vi.stubEnv('TURNSTILE_SECRET', secret);
      vi.stubGlobal('fetch', pass(api));
      const r = await post(api);
      expect(r.status, secret).toBe(403);
      expect(await r.json()).toEqual({ error: "We couldn't confirm this request came from www.podu.dev. Reload the page and try again." });
      expect(r.headers.get('access-control-allow-origin')).toBe(WWW);
      expect(r.headers.get('cache-control')).toBe('no-store');
    }
  });

  it('403 on a hostname mismatch, an action mismatch, or a stale challenge', async () => {
    const other: Api = api === 'check' ? 'lookup' : 'check';
    const replies = [
      pass(api, { hostname: 'dash.podu.dev' }),
      fakeSiteverify({ action: other, challengeTs: h.now.toISOString() }),
      pass(api, { challengeTs: new Date(h.now.getTime() - 301_000).toISOString() }),
    ];
    for (const f of replies) {
      vi.stubGlobal('fetch', f);
      expect((await post(api)).status).toBe(403);
    }
  });

  it('403 without calling Cloudflare when the token is missing or empty while the secret is set', async () => {
    const f = pass(api);
    vi.stubGlobal('fetch', f);
    expect((await post(api, { body: { name: 'freename' } })).status).toBe(403);
    expect((await post(api, { body: { name: 'freename', token: '' } })).status).toBe(403);
    expect(f).not.toHaveBeenCalled();
  });

  it('503 "Try again in a moment." when Cloudflare is down or times out (fails closed)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const impl of [
      async () => {
        throw new TypeError('fetch failed');
      },
      async () => {
        throw new DOMException('timed out', 'TimeoutError');
      },
      async () => new Response('bad gateway', { status: 502 }),
    ]) {
      vi.stubGlobal('fetch', vi.fn(impl));
      const r = await post(api);
      expect(r.status).toBe(503);
      expect(await r.json()).toEqual({ error: 'Try again in a moment.' });
      expect(r.headers.get('access-control-allow-origin')).toBe(WWW);
    }
  });

  it('other origins (or none) get 403 without CORS headers, and Cloudflare is never asked', async () => {
    const f = pass(api);
    vi.stubGlobal('fetch', f);
    for (const origin of ['https://evil.example', DASH, 'http://www.podu.dev', 'https://podu.dev', 'https://www.podu.dev.evil.example', 'null', null]) {
      const r = await post(api, { origin });
      expect(r.status, String(origin)).toBe(403);
      expect(await r.json()).toEqual({ error: 'Request blocked.' });
      expect(r.headers.get('access-control-allow-origin')).toBeNull();
      expect(r.headers.get('access-control-allow-credentials')).toBeNull();
    }
    expect(f).not.toHaveBeenCalled();
  });

  it('origins: www always; PUBLIC_SITE_URL and localhost outside production only', async () => {
    vi.stubGlobal('fetch', pass(api));
    vi.stubEnv('PUBLIC_SITE_URL', 'https://www-preview.example');
    expect((await post(api, { origin: 'https://www-preview.example' })).status).toBe(200);
    expect((await post(api, { origin: 'http://localhost:3001' })).status).toBe(200);
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('RATE_LIMIT_SALT', 'test-salt');
    vi.stubGlobal('fetch', pass(api));
    expect((await post(api, { origin: 'https://www-preview.example' })).status).toBe(403);
    expect((await post(api, { origin: 'http://localhost:3001' })).status).toBe(403);
    expect((await post(api, { origin: WWW })).status).toBe(200);
  });

  it('415 without a JSON content type', async () => {
    for (const type of [null, 'text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data']) {
      const r = await post(api, { type });
      expect(r.status, String(type)).toBe(415);
      expect(await r.json()).toEqual({ error: 'Send the request as JSON.' });
    }
    expect((await post(api, { type: 'application/json; charset=utf-8', body: { name: 'freename' } })).status).toBe(403);
  });

  it('400 for a body that is not the strict shape; 413 when too large', async () => {
    const f = pass(api);
    vi.stubGlobal('fetch', f);
    for (const raw of ['not json', '[]', '{}', JSON.stringify({ name: 5, token: 'tok' }), JSON.stringify({ name: 'a', token: 'tok', extra: 1 }), JSON.stringify({ name: 'a', token: 7 })]) {
      expect((await post(api, { raw })).status, raw).toBe(400);
    }
    expect((await post(api, { raw: JSON.stringify({ name: 'a'.repeat(20_000), token: 'tok' }) })).status).toBe(413);
    expect(f).not.toHaveBeenCalled();
  });

  it('405 with Allow: POST, OPTIONS for GET, PUT, PATCH and DELETE', async () => {
    for (const m of ['GET', 'PUT', 'PATCH', 'DELETE'] as const) {
      const r = await ROUTES[api][m]();
      expect(r.status, m).toBe(405);
      expect(r.headers.get('allow')).toBe('POST, OPTIONS');
      expect(r.headers.get('cache-control')).toBe('no-store');
    }
  });

  it('OPTIONS: 204 for www with POST, Content-Type, Max-Age 600, Vary, no credentials; nothing for other origins', async () => {
    const ok = ROUTES[api].OPTIONS(
      new Request(`${DASH}/api/${api}`, { method: 'OPTIONS', headers: { origin: WWW, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' } }),
    );
    expect(ok.status).toBe(204);
    expect(ok.headers.get('access-control-allow-origin')).toBe(WWW);
    expect(ok.headers.get('access-control-allow-methods')).toBe('POST');
    expect(ok.headers.get('access-control-allow-headers')).toBe('Content-Type');
    expect(ok.headers.get('access-control-max-age')).toBe('600');
    expect(ok.headers.get('vary')).toContain('Origin');
    expect(ok.headers.get('allow')).toBe('POST, OPTIONS');
    expect(ok.headers.get('access-control-allow-credentials')).toBeNull();
    const no = ROUTES[api].OPTIONS(new Request(`${DASH}/api/${api}`, { method: 'OPTIONS', headers: { origin: 'https://evil.example' } }));
    expect(no.status).toBe(204);
    expect(no.headers.get('access-control-allow-origin')).toBeNull();
    expect(no.headers.get('access-control-allow-methods')).toBeNull();
  });

  it('TURNSTILE_SECRET unset: works on rate limits + Origin alone, never asks Cloudflare', async () => {
    vi.stubEnv('TURNSTILE_SECRET', '');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const f = vi.fn();
    vi.stubGlobal('fetch', f);
    expect((await post(api, { body: { name: 'freename' } })).status).toBe(200);
    expect((await post(api, { body: { name: 'freename', token: 'anything' } })).status).toBe(200);
    expect((await post(api, { origin: 'https://evil.example' })).status).toBe(403);
    expect(f).not.toHaveBeenCalled();
  });
});

describe('Turnstile off: one warning per process', () => {
  it('logs exactly once across many calls to both APIs', async () => {
    vi.resetModules();
    const check = await import('@/app/api/check/route');
    const lookup = await import('@/app/api/lookup/route');
    vi.stubEnv('TURNSTILE_SECRET', '');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const call = (m: typeof check) =>
      m.POST(new Request(`${DASH}/api/x`, { method: 'POST', headers: { origin: WWW, 'content-type': 'application/json', 'x-forwarded-for': freshIp() }, body: JSON.stringify({ name: 'readme' }) }));
    for (let i = 0; i < 3; i++) {
      expect((await call(check)).status).toBe(200);
      expect((await call(lookup)).status).toBe(200);
    }
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/Turnstile is off/);
  });
});

describe('answers: the same JSON shapes www parses', () => {
  const ask = async (api: Api, name: string, f: unknown = pass(api)) => {
    vi.stubGlobal('fetch', f);
    const r = await post(api, { body: { name, token: 'tok' } });
    return { status: r.status, body: await r.json() };
  };

  it('check: free / taken / request / reserved / invalid, message on all but free', async () => {
    expect(await ask('check', 'freename')).toEqual({ status: 200, body: { status: 'free' } });
    expect((await ask('check', 'readme')).body).toMatchObject({ status: 'taken', message: expect.any(String) });
    expect((await ask('check', 'ai')).body).toEqual({ status: 'request', message: 'Two-letter names are available on request. Ask for it on the claim page.' });
    expect((await ask('check', 'g00gle')).body).toMatchObject({ status: 'reserved', message: expect.any(String) });
    expect((await ask('check', 'a')).body).toMatchObject({ status: 'invalid', message: expect.any(String) });
    expect((await ask('check', '')).body).toMatchObject({ status: 'invalid' });
    expect((await ask('check', 'a'.repeat(500))).body).toMatchObject({ status: 'invalid' });
  });

  it('lookup: { name, pod } with public fields only, normalised from a pasted URL', async () => {
    const { status, body } = await ask('lookup', '  https://ReadMe.podu.dev/some/path ');
    expect(status).toBe(200);
    expect(Object.keys(body).sort()).toEqual(['name', 'pod']);
    expect(body.name).toBe('readme');
    expect(body.pod).toMatchObject({ name: 'readme', owner: 'z****', records: { '@': { CNAME: 'cname.vercel-dns.com' } } });
    expect(Object.keys(body.pod).sort()).toEqual(['claimedAt', 'history', 'lastScan', 'name', 'owner', 'ownerProvider', 'records', 'status', 'verification']);
    expect(JSON.stringify(body)).not.toContain('zed@example.com');
  });

  it('lookup: { name, check } when nobody has it', async () => {
    expect(await ask('lookup', 'nobodyhasthis')).toEqual({ status: 200, body: { name: 'nobodyhasthis', check: { status: 'free' } } });
    expect((await ask('lookup', 'www')).body.check).toMatchObject({ status: 'reserved', message: expect.any(String) });
  });

  it('lookup: 400 { error } for empty input or more than 100 characters, before Turnstile', async () => {
    const f = vi.fn();
    for (const name of ['', '   ', 'https://']) expect(await ask('lookup', name, f)).toEqual({ status: 400, body: { error: 'Enter a pod name to look up.' } });
    expect(await ask('lookup', 'a'.repeat(101), f)).toEqual({ status: 400, body: { error: 'Enter at most 100 characters.' } });
    expect(f).not.toHaveBeenCalled();
  });
});

describe('per-IP limits come before any siteverify call', () => {
  it.each([
    ['check', 20, 'Too many checks. Wait a minute and try again.'],
    ['lookup', 10, 'Too many lookups. Wait a minute and try again.'],
  ] as const)('%s: over the 10-second burst is 429 with Retry-After and CORS, and Cloudflare is not asked', async (api, burst, error) => {
    h.now = new Date('2027-02-10T11:00:03.000Z');
    const f = pass(api);
    vi.stubGlobal('fetch', f);
    const ip = freshIp();
    for (let i = 0; i < burst; i++) expect((await post(api, { ip })).status).toBe(200);
    const r = await post(api, { ip });
    expect(r.status).toBe(429);
    expect(await r.json()).toEqual({ error });
    expect(r.headers.get('retry-after')).toBe('7');
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.headers.get('access-control-allow-origin')).toBe(WWW);
    expect(r.headers.get('access-control-expose-headers')).toBe('Retry-After');
    expect(f).toHaveBeenCalledTimes(burst);
    expect((await post(api)).status).toBe(200);
    h.now = new Date('2027-02-10T10:00:00.000Z');
  });
});
