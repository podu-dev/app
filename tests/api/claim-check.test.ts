import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { createTestDb } from '../helpers/db';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { pods, rateLimits, users } from '@/db/schema';
import type { Db } from '@/db/client';

const h = vi.hoisted(() => ({
  session: null as null | { user: { id: number; login: string } },
  deps: null as unknown,
  now: new Date('2026-11-23T10:00:00.000Z'),
}));
vi.mock('@/auth', () => ({ auth: async () => (await import('../helpers/session')).withSignIn(h.session) }));
vi.mock('@/lib/deps', () => ({ getDeps: () => h.deps }));

import * as route from '@/app/api/claim/check/route';

const { POST } = route;

const ORIGIN = 'http://localhost:3000';
const DAY = 86_400_000;
let db: Db;
let uid = 71_000;

async function login(): Promise<number> {
  const id = ++uid;
  await db.insert(users).values({ id, login: `cc${id}`, ghCreatedAt: new Date(Date.now() - 400 * DAY) });
  h.session = { user: { id, login: `cc${id}` } };
  return id;
}
const post = (body: unknown, o: { origin?: string | null; ct?: string; raw?: string } = {}) => {
  const headers: Record<string, string> = { 'content-type': o.ct ?? 'application/json' };
  if (o.origin !== null) headers.origin = o.origin ?? ORIGIN;
  return POST(new Request(`${ORIGIN}/api/claim/check`, { method: 'POST', headers, body: o.raw ?? JSON.stringify(body) }));
};

beforeAll(async () => {
  db = await createTestDb();
  h.deps = { db, dns: new FakeDnsProvider(), now: () => h.now };
});
beforeEach(() => {
  h.session = null;
  delete process.env.AUTH_URL;
});

describe('POST /api/claim/check (the signed-in Claim form name check)', () => {
  it('401 when signed out, and nothing is counted', async () => {
    const r = await post({ name: 'freename' });
    expect(r.status).toBe(401);
    expect(await r.json()).toEqual({ error: 'Sign in first.' });
    expect(await db.select().from(rateLimits)).toHaveLength(0);
  });

  it('403 from another origin, without an Origin header, or without a JSON content type', async () => {
    await login();
    expect((await post({ name: 'a' }, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await post({ name: 'a' }, { origin: null })).status).toBe(403);
    expect((await post({ name: 'a' }, { ct: 'text/plain' })).status).toBe(403);
    const r = await post({ name: 'a' }, { origin: 'https://www.podu.dev' });
    expect(await r.json()).toEqual({ error: 'Request blocked.' });
  });

  it('returns the NameCheck for free, taken, invalid and request-only names, no-store', async () => {
    const id = await login();
    const free = await post({ name: 'freename' });
    expect(free.status).toBe(200);
    expect(free.headers.get('Cache-Control')).toBe('no-store');
    expect(await free.json()).toEqual({ status: 'free' });

    await db.insert(pods).values({ name: 'takenone', userId: id, host: null, status: 'reserved', records: {}, reservedUntil: new Date(h.now.getTime() + 14 * DAY) });
    expect(await (await post({ name: 'takenone' })).json()).toEqual({ status: 'taken', message: 'Taken.' });

    const invalid = await (await post({ name: '-bad-' })).json();
    expect(invalid.status).toBe('invalid');
    expect(typeof invalid.message).toBe('string');
  });

  it('400 for a body that is not {name: string}', async () => {
    await login();
    expect((await post({ name: 5 })).status).toBe(400);
    expect((await post({ name: 'a', extra: 1 })).status).toBe(400);
    expect((await post(null, { raw: 'not json' })).status).toBe(400);
    expect((await post({ name: 'x'.repeat(101) })).status).toBe(400);
  });

  it('per-user limit: the 61st check in a minute is 429 with Retry-After; another user is unaffected', async () => {
    h.now = new Date('2026-11-23T11:00:10.000Z');
    await login();
    for (let i = 0; i < 60; i++) expect((await post({ name: `free${i}` })).status).toBe(200);
    const r = await post({ name: 'onemore' });
    expect(r.status).toBe(429);
    expect(await r.json()).toEqual({ error: 'Too many checks. Wait a minute and try again.' });
    expect(r.headers.get('Retry-After')).toBe('50');
    await login();
    expect((await post({ name: 'onemore' })).status).toBe(200);
    const buckets = new Set((await db.select().from(rateLimits)).map((x) => x.bucket));
    expect([...buckets].sort()).toEqual(['claim-check:3600', 'claim-check:60']);
  });

  it('only POST is exported (Next answers 405 to GET, so the name never sits in a URL or a log)', () => {
    expect(Object.keys(route).filter((k) => /^[A-Z]+$/.test(k))).toEqual(['POST']);
  });
});
