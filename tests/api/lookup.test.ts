import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { createTestDb } from '../helpers/db';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { pods, providerAccounts, rateLimits, users } from '@/db/schema';
import type { Db } from '@/db/client';

const h = vi.hoisted(() => ({ deps: null as unknown, now: new Date('2026-11-18T10:00:00.000Z') }));
vi.mock('@/auth', () => ({ auth: async () => null }));
vi.mock('@/lib/deps', () => ({ getDeps: () => h.deps }));

import { POST as LOOKUP } from '@/app/api/lookup/route';

const WWW = 'https://www.podu.dev';
let db: Db;

const lookup = (name: string, ip: string) =>
  LOOKUP(
    new Request('https://dash.podu.dev/api/lookup', {
      method: 'POST',
      headers: { origin: WWW, 'content-type': 'application/json', 'x-forwarded-for': ip },
      body: JSON.stringify({ name }),
    }),
  );

beforeAll(async () => {
  db = await createTestDb();
  h.deps = { db, dns: new FakeDnsProvider(), now: () => h.now };
  await db.insert(users).values({ id: 77, login: 'zed', ghCreatedAt: new Date('2020-01-01'), email: 'zed@example.com' });
  await db.insert(pods).values({
    name: 'readme',
    userId: 77,
    host: 'vercel',
    records: { '@': { CNAME: 'cname.vercel-dns.com' } },
    status: 'active',
    description: 'private note',
    dnsError: 'secret detail',
  });
  // A GitLab-first owner who linked a GitHub account later, under another login.
  await db.insert(users).values({ id: 78, login: 'gl-ann', ghCreatedAt: new Date('2020-01-01'), email: 'ann@example.com' });
  await db.insert(providerAccounts).values([
    { userId: 78, provider: 'gitlab', providerAccountId: '501', login: 'gl-ann', accountCreatedAt: new Date('2020-01-01') },
    { userId: 78, provider: 'github', providerAccountId: '502', login: 'gh-ann', accountCreatedAt: new Date('2020-01-01') },
  ]);
  await db.insert(pods).values({ name: 'annpod', userId: 78, host: 'vercel', records: { '@': { CNAME: 'cname.vercel-dns.com' } }, status: 'active' });
});
// Turnstile off here (tests/api/www-apis.test.ts covers Turnstile, CORS and methods for both APIs).
beforeEach(() => {
  vi.stubEnv('TURNSTILE_SECRET', '');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('POST /api/lookup', () => {
  it('200 { name, pod }, no-store', async () => {
    const r = await lookup('readme', '203.0.113.1');
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(await r.json()).toMatchObject({ name: 'readme', pod: { name: 'readme', owner: 'z****', ownerProvider: 'github', status: 'live' } });
    // The full username never leaves the API.
    expect(JSON.stringify(await (await lookup('readme', '203.0.113.9')).json())).not.toContain('zed');
  });

  it("names the owner by their first sign-in account and its provider (a GitLab-first owner is GitLab, not GitHub)", async () => {
    const r = await lookup('annpod', '203.0.113.3');
    expect((await r.json()).pod).toMatchObject({ owner: 'gl****n', ownerProvider: 'gitlab' });
  });

  it('never returns private fields', async () => {
    const text = await (await lookup('readme', '203.0.113.1')).text();
    for (const s of ['zed@example.com', 'private note', 'secret detail', 'userId', 'user_id', '"id"']) expect(text).not.toContain(s);
  });

  it('200 { name, check } when nobody has it: invalid / reserved / request always carry a message', async () => {
    const invalid = await (await lookup('bad_name!', '203.0.113.2')).json();
    expect(invalid.check.status).toBe('invalid');
    expect(typeof invalid.check.message).toBe('string');
    const request = await (await lookup('ab', '203.0.113.2')).json();
    expect(request.check.status).toBe('request');
    expect(request.check.message.length).toBeGreaterThan(0);
  });

  it('the 31st lookup in a minute is 429 with Retry-After; its own buckets, apart from the checker', async () => {
    const start = Date.parse('2026-11-18T10:05:00.000Z');
    for (let i = 0; i < 30; i++) {
      h.now = new Date(start + Math.floor(i / 10) * 10_000);
      expect((await lookup('readme', '203.0.113.9')).status).toBe(200);
    }
    h.now = new Date('2026-11-18T10:05:40.000Z');
    const r = await lookup('readme', '203.0.113.9');
    expect(r.status).toBe(429);
    expect(await r.json()).toEqual({ error: 'Too many lookups. Wait a minute and try again.' });
    expect(r.headers.get('Retry-After')).toBe('20');
    expect(r.headers.get('cache-control')).toBe('no-store');
    const buckets = new Set((await db.select().from(rateLimits)).map((x) => x.bucket));
    expect(buckets).toEqual(new Set(['lookup:10', 'lookup:60', 'lookup:3600']));
  });

  it('500 { error } with no-store, CORS and no internals when the database fails', async () => {
    const saved = h.deps;
    h.deps = {
      ...(saved as object),
      db: {
        insert: () => {
          throw Object.assign(new Error('password=hunter2'), { code: 'ECONNREFUSED' });
        },
      },
    };
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const r = await lookup('readme', '203.0.113.4');
      expect(r.status).toBe(500);
      expect(r.headers.get('cache-control')).toBe('no-store');
      expect(r.headers.get('access-control-allow-origin')).toBe(WWW);
      const text = await r.text();
      expect(text).not.toContain('hunter2');
      expect(JSON.parse(text)).toEqual({ error: 'Something went wrong. Please try again.' });
    } finally {
      h.deps = saved;
      spy.mockRestore();
    }
  });
});
