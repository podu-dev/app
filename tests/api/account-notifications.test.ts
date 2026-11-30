import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { auditLog, users } from '@/db/schema';
import type { Db } from '@/db/client';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { createTestDb } from '../helpers/db';

const h = vi.hoisted(() => ({ session: null as null | { user: { id: number; login: string } }, deps: null as unknown }));
vi.mock('@/auth', () => ({ auth: async () => (await import('../helpers/session')).withSignIn(h.session) }));
vi.mock('@/lib/deps', () => ({ getDeps: () => h.deps }));

import { PATCH } from '@/app/api/account/notifications/route';

const ORIGIN = 'http://localhost:3000';
const DAY = 86_400_000;
let db: Db;
let uid = 81_000;

async function login(over: Partial<typeof users.$inferInsert> = {}) {
  const id = ++uid;
  const user = { id, login: `Note${id}` };
  await db.insert(users).values({ id, login: user.login, ghCreatedAt: new Date(Date.now() - 400 * DAY), ...over });
  h.session = { user };
  return user;
}
const req = (o: { body?: unknown; raw?: string; origin?: string | null; ct?: string | null } = {}) => {
  const headers: Record<string, string> = {};
  if (o.origin !== null) headers.origin = o.origin ?? ORIGIN;
  if (o.ct !== null) headers['content-type'] = o.ct ?? 'application/json';
  return new Request(`${ORIGIN}/api/account/notifications`, { method: 'PATCH', headers, body: o.raw ?? (o.body === undefined ? undefined : JSON.stringify(o.body)) });
};
const row = async (id: number) => (await db.select().from(users).where(eq(users.id, id)))[0];
const audits = (id: number) => db.select().from(auditLog).where(and(eq(auditLog.userId, id), eq(auditLog.action, 'notify_settings')));

beforeAll(async () => {
  db = await createTestDb();
  h.deps = { db, dns: new FakeDnsProvider(), now: () => new Date('2027-03-01T12:10:00Z') };
});
beforeEach(() => {
  h.session = null;
  delete process.env.AUTH_URL;
});

describe('PATCH /api/account/notifications', () => {
  it('200: turns health alerts off and on again; each change writes one audit row with before and after', async () => {
    const u = await login();
    expect((await row(u.id)).notifyHealth).toBe(true);
    const r = await PATCH(req({ body: { notifyHealth: false } }));
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, notifyHealth: false });
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect((await row(u.id)).notifyHealth).toBe(false);
    expect(await audits(u.id)).toEqual([
      expect.objectContaining({ actor: `@${u.login}`, podName: null, before: { notifyHealth: true }, after: { notifyHealth: false } }),
    ]);
    expect((await PATCH(req({ body: { notifyHealth: true } }))).status).toBe(200);
    expect((await row(u.id)).notifyHealth).toBe(true);
    expect(await audits(u.id)).toHaveLength(2);
  });

  it('200 with no change and no audit row when the value is already set', async () => {
    const u = await login({ notifyHealth: false });
    const r = await PATCH(req({ body: { notifyHealth: false } }));
    expect(r.status).toBe(200);
    expect(await audits(u.id)).toHaveLength(0);
  });

  it('401 when not signed in', async () => {
    const r = await PATCH(req({ body: { notifyHealth: false } }));
    expect(r.status).toBe(401);
  });

  it('403 from another origin, without an Origin, or without a JSON content type; nothing changes', async () => {
    const u = await login();
    for (const r of [req({ body: { notifyHealth: false }, origin: 'https://evil.example' }), req({ body: { notifyHealth: false }, origin: null }), req({ raw: '{"notifyHealth":false}', ct: 'text/plain' })]) {
      const res = await PATCH(r);
      expect(res.status).toBe(403);
    }
    expect((await row(u.id)).notifyHealth).toBe(true);
  });

  it('400 for a non-boolean, a missing key, an extra key or bad JSON; other settings are not accepted', async () => {
    const u = await login();
    for (const body of [{ notifyHealth: 'false' }, {}, { notifyHealth: false, email: 'x@example.com' }, { notifyReminders: false }, null]) {
      expect((await PATCH(req({ body }))).status).toBe(400);
    }
    expect((await PATCH(req({ raw: '{not json' }))).status).toBe(400);
    expect((await row(u.id)).notifyHealth).toBe(true);
    expect(await audits(u.id)).toHaveLength(0);
  });

  it('404 when the account row is gone (deleted in another tab)', async () => {
    h.session = { user: { id: 81_999, login: 'ghost' } };
    expect((await PATCH(req({ body: { notifyHealth: false } }))).status).toBe(404);
  });

  it('429 after 10 changes in a minute, with Retry-After; counted per user', async () => {
    await login();
    for (let i = 0; i < 10; i++) expect((await PATCH(req({ body: { notifyHealth: i % 2 === 0 } }))).status).toBe(200);
    const r = await PATCH(req({ body: { notifyHealth: true } }));
    expect(r.status).toBe(429);
    expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0);
    await login();
    expect((await PATCH(req({ body: { notifyHealth: false } }))).status).toBe(200);
  });
});
