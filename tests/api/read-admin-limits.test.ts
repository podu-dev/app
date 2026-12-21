import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import { ensureAdmin } from '../helpers/admins';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { rateLimits, users } from '@/db/schema';
import type { Db } from '@/db/client';

/**
 * The signed-in lists, account deletion per user, and admin writes per admin are
 * rate-limited, each 429 with Retry-After and no-store.
 */

const h = vi.hoisted(() => ({
  session: null as null | { user: { id: number; login: string } },
  deps: null as unknown,
  now: new Date('2027-03-01T10:00:15.000Z'),
}));
vi.mock('@/auth', () => ({ auth: async () => (await import('../helpers/session')).withSignIn(h.session), signOut: vi.fn() }));
vi.mock('@/lib/deps', () => ({ getDeps: () => h.deps }));

import { GET as PODS } from '@/app/api/pods/route';
import { GET as NAME_REQUESTS } from '@/app/api/name-requests/route';
import { GET as NS_REQUESTS } from '@/app/api/ns-requests/route';
import { GET as MX_REQUESTS } from '@/app/api/mx-requests/route';
import { POST as ACCOUNT_DELETE } from '@/app/api/account/delete/route';
import { POST as RESYNC } from '@/app/api/admin/pods/[name]/resync/route';
import { POST as MAIL_TEST } from '@/app/api/admin/mail/test/route';

const ORIGIN = 'http://localhost:3000';
const ADMIN_ID = 4242;
const WAIT = 'Too many requests. Wait a minute and try again.';
let db: Db;
let uid = 70_000;

async function login(id = ++uid) {
  await db.insert(users).values({ id, login: `l${id}`, ghCreatedAt: new Date('2020-01-01') }).onConflictDoNothing();
  h.session = { user: { id, login: `l${id}` } };
  return id;
}
const expect429 = async (r: Response, error: string) => {
  expect(r.status).toBe(429);
  expect(await r.json()).toEqual({ error });
  expect(Number(r.headers.get('Retry-After'))).toBeGreaterThan(0);
  expect(r.headers.get('Cache-Control')).toBe('no-store');
};
const post = (path: string, body: unknown, o: { ip?: string; origin?: string } = {}) =>
  new Request(ORIGIN + path, {
    method: 'POST',
    headers: { origin: o.origin ?? ORIGIN, 'content-type': 'application/json', 'x-real-ip': o.ip ?? '203.0.113.90' },
    body: JSON.stringify(body),
  });

beforeAll(async () => {
  db = await createTestDb();
  h.deps = { db, dns: new FakeDnsProvider(), now: () => h.now, isUnsafeTarget: async () => false };
  await ensureAdmin(db, ADMIN_ID, `l${ADMIN_ID}`);
});
beforeEach(() => {
  h.session = null;
  delete process.env.AUTH_URL;
});

describe('signed-in lists: 120 per minute, 1200 per hour per user, one bucket for the four lists', () => {
  const LISTS = [PODS, NAME_REQUESTS, NS_REQUESTS, MX_REQUESTS];

  it('the 121st list read in a minute is a 429; another user is unaffected; the next minute reads again', async () => {
    h.now = new Date('2027-03-01T10:00:15.000Z');
    const me = await login();
    for (let i = 0; i < 120; i++) expect((await LISTS[i % 4]()).status).toBe(200);
    for (const list of LISTS) await expect429(await list(), WAIT);
    await login();
    expect((await PODS()).status).toBe(200);
    h.session = { user: { id: me, login: `l${me}` } };
    h.now = new Date('2027-03-01T10:01:01.000Z');
    expect((await NS_REQUESTS()).status).toBe(200);
  });

  it('1200 per hour', async () => {
    await login();
    for (let m = 0; m < 10; m++) {
      h.now = new Date(Date.UTC(2027, 2, 1, 12, m, 5));
      for (let i = 0; i < 120; i++) expect((await PODS()).status).toBe(200);
    }
    h.now = new Date('2027-03-01T12:10:05.000Z');
    await expect429(await PODS(), WAIT);
  });

  it('signed out: 401 and nothing counted', async () => {
    const count = async () => (await db.select().from(rateLimits).where(eq(rateLimits.bucket, 'user-list:60'))).length;
    const before = await count();
    for (const list of LISTS) expect((await list()).status).toBe(401);
    expect(await count()).toBe(before);
  });
});

describe('account deletion: also per user (5 per minute, 10 per hour), whatever the address', () => {
  it('five attempts from five addresses, then the sixth from a fresh address is a 429', async () => {
    h.now = new Date('2027-03-01T14:00:10.000Z');
    await login();
    for (let i = 0; i < 5; i++) expect((await ACCOUNT_DELETE(post('/api/account/delete', { confirm: 'wrong' }, { ip: `203.0.113.${100 + i}` }))).status).toBe(400);
    await expect429(await ACCOUNT_DELETE(post('/api/account/delete', { confirm: 'wrong' }, { ip: '203.0.113.120' })), 'Too many attempts. Wait a while and try again.');
  });
});

describe('admin writes: 60 per minute, 600 per hour per admin', () => {
  const resync = (o: { origin?: string } = {}) => RESYNC(post('/api/admin/pods/x/resync', {}, o), { params: Promise.resolve({ name: 'no-such-pod' }) });

  it('the 61st admin write in a minute is a 429 (any admin route); non-admins still get 404 and use nothing', async () => {
    h.now = new Date('2027-03-01T16:00:10.000Z');
    await login(ADMIN_ID);
    for (let i = 0; i < 60; i++) expect((await resync()).status).toBe(404);
    await expect429(await resync(), WAIT);
    await expect429(await MAIL_TEST(post('/api/admin/mail/test', {}), { params: Promise.resolve({}) }), WAIT);
    // A non-admin: 404 as before, before any limit.
    await login();
    const r = await resync();
    expect(r.status).toBe(404);
    expect(await r.json()).toEqual({ error: 'Not found.' });
    // The next minute the admin can act again.
    await login(ADMIN_ID);
    h.now = new Date('2027-03-01T16:01:01.000Z');
    expect((await resync()).status).toBe(404);
  });

  it('a CSRF-blocked request is refused before it counts', async () => {
    h.now = new Date('2027-03-01T18:00:10.000Z');
    await login(ADMIN_ID);
    for (let i = 0; i < 70; i++) expect((await resync({ origin: 'https://evil.example' })).status).toBe(403);
    expect((await resync()).status).toBe(404);
    const [row] = await db
      .select()
      .from(rateLimits)
      .where(and(eq(rateLimits.bucket, 'admin-write:60'), eq(rateLimits.windowStart, new Date('2027-03-01T18:00:00.000Z'))));
    expect(row.hits).toBe(1);
  });
});
