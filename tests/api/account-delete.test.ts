import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { auditLog, nameRequests, pods, users } from '@/db/schema';
import type { Db } from '@/db/client';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { SELF_DELETE_MESSAGES } from '@/lib/account/delete';
import { createTestDb } from '../helpers/db';

const h = vi.hoisted(() => ({
  session: null as null | { user: { id: number; login: string } },
  deps: null as unknown,
  signOut: vi.fn(async () => ({ redirect: '/' })),
}));
vi.mock('@/auth', () => ({ auth: async () => (await import('../helpers/session')).withSignIn(h.session), signOut: h.signOut }));
vi.mock('@/lib/deps', () => ({ getDeps: () => h.deps }));

import { POST } from '@/app/api/account/delete/route';

const ORIGIN = 'http://localhost:3000';
const DAY = 86_400_000;
let db: Db;
let uid = 70_000;
let ip = 0;

async function login(over: Partial<typeof users.$inferInsert> = {}): Promise<{ id: number; login: string }> {
  const id = ++uid;
  const user = { id, login: `Del${id}` };
  await db.insert(users).values({ id, login: user.login, ghCreatedAt: new Date(Date.now() - 400 * DAY), ...over });
  h.session = { user };
  return user;
}
// Each test gets its own client address, so the per-address limit only bites where a test means it to.
const req = (o: { body?: unknown; raw?: string; origin?: string | null; ct?: string | null; ip?: string } = {}) => {
  const headers: Record<string, string> = { 'x-forwarded-for': o.ip ?? `203.0.113.${++ip % 250}` };
  if (o.origin !== null) headers.origin = o.origin ?? ORIGIN;
  if (o.ct !== null) headers['content-type'] = o.ct ?? 'application/json';
  return new Request(`${ORIGIN}/api/account/delete`, { method: 'POST', headers, body: o.raw ?? (o.body === undefined ? undefined : JSON.stringify(o.body)) });
};
const userRow = async (id: number) => (await db.select().from(users).where(eq(users.id, id)))[0];

beforeAll(async () => {
  db = await createTestDb();
  // A fixed clock keeps the rate-limit window from turning over mid-test.
  h.deps = { db, dns: new FakeDnsProvider(), now: () => new Date('2027-03-01T12:10:00Z') };
});
beforeEach(() => {
  h.session = null;
  h.signOut.mockClear();
  delete process.env.AUTH_URL;
});
afterEach(() => vi.restoreAllMocks());

describe('POST /api/account/delete', () => {
  it('200: deletes the account and its open requests, writes the id-only audit row, then signs out', async () => {
    const u = await login();
    await db.insert(nameRequests).values({ name: `dl${u.id}`, userId: u.id, reason: 'reason text here', host: 'vercel', records: { '@': { CNAME: 'cname.vercel-dns.com' } } });
    const r = await POST(req({ body: { confirm: u.login.toLowerCase() } }));
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true });
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(await userRow(u.id)).toBeUndefined();
    expect(await db.select().from(nameRequests).where(eq(nameRequests.userId, u.id))).toEqual([]);
    const audit = (await db.select().from(auditLog).where(eq(auditLog.userId, u.id))).filter((a) => a.action === 'user_delete');
    expect(audit).toEqual([expect.objectContaining({ actor: 'self', podName: null, before: null, after: { user: u.id } })]);
    expect(h.signOut).toHaveBeenCalledTimes(1);
    expect(h.signOut).toHaveBeenCalledWith({ redirect: false });
  });

  it('401 when not signed in; nothing deleted, no sign-out', async () => {
    const r = await POST(req({ body: { confirm: 'x' } }));
    expect(r.status).toBe(401);
    expect(await r.json()).toEqual({ error: 'Sign in first.' });
    expect(h.signOut).not.toHaveBeenCalled();
  });

  it.each([
    ['another origin', { origin: 'https://evil.example' }],
    ['no origin', { origin: null }],
    ['a form post', { ct: 'application/x-www-form-urlencoded' }],
  ])('403 for %s (CSRF), account kept', async (_label, o) => {
    const u = await login();
    const r = await POST(req({ body: { confirm: u.login }, ...o }));
    expect(r.status).toBe(403);
    expect(await userRow(u.id)).toBeDefined();
    expect(h.signOut).not.toHaveBeenCalled();
  });

  it('409 while any pod remains, including a taken-down one; account kept, still signed in', async () => {
    for (const status of ['active', 'suspended'] as const) {
      const u = await login();
      await db.insert(pods).values({ name: `dp${u.id}`, userId: u.id, host: 'vercel', records: { '@': { CNAME: 'cname.vercel-dns.com' } }, status });
      const r = await POST(req({ body: { confirm: u.login } }));
      expect(r.status, status).toBe(409);
      expect(await r.json()).toEqual({ error: SELF_DELETE_MESSAGES.hasPods });
      expect(await userRow(u.id)).toBeDefined();
    }
    expect(h.signOut).not.toHaveBeenCalled();
  });

  it('403 for a banned account', async () => {
    const u = await login({ bannedAt: new Date(), banReason: 'spam' });
    const r = await POST(req({ body: { confirm: u.login } }));
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ error: SELF_DELETE_MESSAGES.banned });
    expect(await userRow(u.id)).toBeDefined();
    expect(h.signOut).not.toHaveBeenCalled();
  });

  it('400 for a wrong confirmation or a bad body', async () => {
    const u = await login();
    const wrong = await POST(req({ body: { confirm: 'someone-else' } }));
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toEqual({ error: SELF_DELETE_MESSAGES.confirm });
    for (const o of [{ body: {} }, { body: { confirm: 5 } }, { raw: '{' }, { body: { confirm: 'x'.repeat(300) } }]) {
      expect((await POST(req(o))).status).toBe(400);
    }
    expect(await userRow(u.id)).toBeDefined();
  });

  it('429 after too many attempts from one address, with Retry-After', async () => {
    const u = await login();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await POST(req({ body: { confirm: 'wrong' }, ip: '203.0.113.251' }))).status);
    // 5 a minute (the clock is fixed, so every attempt is in one minute).
    expect(statuses).toEqual([400, 400, 400, 400, 400, 429]);
    const r = await POST(req({ body: { confirm: u.login }, ip: '203.0.113.251' }));
    expect(r.status).toBe(429);
    expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await userRow(u.id)).toBeDefined();
  });
});
