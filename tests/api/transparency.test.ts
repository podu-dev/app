import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Db } from '@/db/client';
import { auditLog, transparencyCounts } from '@/db/schema';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { createTestDb } from '../helpers/db';

const h = vi.hoisted(() => ({ deps: null as unknown, now: new Date('2027-03-01T12:00:00.000Z'), sessionReads: 0 }));
// The endpoint must never read the session.
vi.mock('@/auth', () => ({
  auth: async () => {
    h.sessionReads++;
    throw new Error('session read');
  },
}));
vi.mock('@/lib/deps', () => ({ getDeps: () => h.deps }));

import * as ROUTE from '@/app/api/transparency/route';
import { config as middlewareConfig } from '@/middleware';

const DASH = 'https://dash.podu.dev';
const WWW = 'https://www.podu.dev';
const CACHE = 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400';
let db: Db;

const get = (origin: string | null = WWW, method = 'GET') =>
  new Request(`${DASH}/api/transparency`, { method, headers: origin ? { origin } : {} });

beforeAll(async () => {
  db = await createTestDb();
  h.deps = { db, dns: new FakeDnsProvider(), now: () => h.now };
  await db.insert(transparencyCounts).values({ month: '2026-12', action: 'takedown', reason: 'report', count: 2 });
  await db.insert(auditLog).values([
    { actor: '@moderatorlogin', userId: 9, action: 'takedown', podName: 'secretpodname', before: { host: 'h', records: { '@': { A: ['203.0.113.9'] } } }, after: { reason: 'report', note: 'Report text about Jane Doe', report: 12 }, createdAt: new Date('2027-02-20T00:00:00Z') },
    { actor: 'system', action: 'release', podName: 'anotherpodname', before: { reason: 'Free text naming a person', records: {} }, after: null, createdAt: new Date('2027-02-21T00:00:00Z') },
    { actor: '@claimerlogin', userId: 10, action: 'claim', podName: 'claimedpodname', after: { note: 'hello' }, createdAt: new Date('2027-02-22T00:00:00Z') },
  ]);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('GET /api/transparency', () => {
  it('200 with the counts per month and generatedAt; public cache; CORS for www without credentials', async () => {
    const r = await ROUTE.GET(get());
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({
      months: { '2027-02': { release: { other: 1 }, takedown: { report: 1 } }, '2026-12': { takedown: { report: 2 } } },
      generatedAt: h.now.toISOString(),
    });
    expect(r.headers.get('cache-control')).toBe(CACHE);
    expect(r.headers.get('content-type')).toContain('application/json');
    expect(r.headers.get('vary')).toContain('Origin');
    expect(r.headers.get('access-control-allow-origin')).toBe(WWW);
    expect(r.headers.get('access-control-allow-credentials')).toBeNull();
    expect(r.headers.get('set-cookie')).toBeNull();
  });

  it('the body has counts only: no pod names, logins, ids, addresses or report text', async () => {
    const text = await (await ROUTE.GET(get())).text();
    for (const leak of ['secretpodname', 'anotherpodname', 'claimedpodname', 'moderatorlogin', 'claimerlogin', 'Jane', 'naming a person', '203.0.113', 'note', 'hello']) {
      expect(text).not.toContain(leak);
    }
  });

  it('outside production: no CORS header for another origin or no origin; the answer still varies on Origin', async () => {
    for (const origin of ['https://evil.example', 'https://podu.dev', 'https://dash.podu.dev', null]) {
      const r = await ROUTE.GET(get(origin));
      expect(r.status, String(origin)).toBe(200);
      expect(r.headers.get('access-control-allow-origin'), String(origin)).toBeNull();
      expect(r.headers.get('vary')).toContain('Origin');
    }
  });

  it('outside production: a localhost origin (a local run of the static site) gets its own origin back', async () => {
    expect((await ROUTE.GET(get('http://localhost:3000'))).headers.get('access-control-allow-origin')).toBe('http://localhost:3000');
  });

  it('in production every GET answer allows www, whatever the Origin, so a cached copy always works for www', async () => {
    // A CDN may not key its cache on Origin: a copy cached from a request without Origin must still carry the header.
    vi.stubEnv('NODE_ENV', 'production');
    for (const origin of [WWW, null, 'https://evil.example', 'http://localhost:3000', 'https://dash.podu.dev']) {
      const r = await ROUTE.GET(get(origin));
      expect(r.status, String(origin)).toBe(200);
      expect(r.headers.get('cache-control'), String(origin)).toBe(CACHE);
      expect(r.headers.get('access-control-allow-origin'), String(origin)).toBe(WWW);
      expect(r.headers.get('access-control-allow-credentials'), String(origin)).toBeNull();
      expect(r.headers.get('access-control-expose-headers'), String(origin)).toBeNull();
      expect(r.headers.get('vary'), String(origin)).toContain('Origin');
    }
  });

  it('in production the preflight still allows only www', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    expect((await ROUTE.OPTIONS(get(WWW, 'OPTIONS'))).headers.get('access-control-allow-origin')).toBe(WWW);
    expect((await ROUTE.OPTIONS(get('http://localhost:3000', 'OPTIONS'))).headers.get('access-control-allow-origin')).toBeNull();
  });

  it('503 no-store on a database failure, and the error is logged as a code only', async () => {
    const refuse = () => {
      throw Object.assign(new Error('connect ECONNREFUSED secret-host'), { code: 'ECONNREFUSED' });
    };
    const failing = { ...(h.deps as object), db: { select: refuse, transaction: refuse } };
    const saved = h.deps;
    h.deps = failing;
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const r = await ROUTE.GET(get());
      expect(r.status).toBe(503);
      expect(await r.json()).toEqual({ error: 'Try again in a moment.' });
      expect(r.headers.get('cache-control')).toBe('no-store');
      expect(r.headers.get('access-control-allow-origin')).toBe(WWW);
      expect(r.headers.get('vary')).toContain('Origin');
      expect(log).toHaveBeenCalled();
      expect(JSON.stringify(log.mock.calls)).not.toContain('secret-host');
      expect(JSON.stringify(log.mock.calls)).toContain('ECONNREFUSED');
    } finally {
      h.deps = saved;
    }
  });

  it('503 when the dependencies themselves cannot be built', async () => {
    const saved = h.deps;
    h.deps = null;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const r = await ROUTE.GET(get());
      expect(r.status).toBe(503);
      expect(r.headers.get('cache-control')).toBe('no-store');
    } finally {
      h.deps = saved;
    }
  });

  it('OPTIONS: 204, GET only, no credentials; Allow-* only for www', async () => {
    const r = await ROUTE.OPTIONS(get(WWW, 'OPTIONS'));
    expect(r.status).toBe(204);
    expect(r.headers.get('allow')).toBe('GET, OPTIONS');
    expect(r.headers.get('access-control-allow-origin')).toBe(WWW);
    expect(r.headers.get('access-control-allow-methods')).toBe('GET');
    expect(r.headers.get('access-control-allow-credentials')).toBeNull();
    expect(r.headers.get('vary')).toContain('Origin');

    const other = await ROUTE.OPTIONS(get('https://evil.example', 'OPTIONS'));
    expect(other.status).toBe(204);
    expect(other.headers.get('access-control-allow-origin')).toBeNull();
    expect(other.headers.get('access-control-allow-methods')).toBeNull();
  });

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'] as const)('%s is 405 with Allow: GET, OPTIONS', async (method) => {
    const r = await ROUTE[method]();
    expect(r.status).toBe(405);
    expect(r.headers.get('allow')).toBe('GET, OPTIONS');
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(await r.json()).toEqual({ error: 'Use GET.' });
  });

  it('never reads the session, and the middleware does not run on it', async () => {
    await ROUTE.GET(get());
    await ROUTE.OPTIONS(get(WWW, 'OPTIONS'));
    expect(h.sessionReads).toBe(0);
    for (const m of middlewareConfig.matcher) expect(m.startsWith('/api')).toBe(false);
  });
});
