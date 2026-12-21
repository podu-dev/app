import { describe, it, expect, beforeAll } from 'vitest';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { auditLog, pods, users } from '@/db/schema';
import type { Db } from '@/db/client';
import { LIMITS, claimPod, effectivePodLimit, podLimitFor, podLimitInfo, type Deps, type SessionUser } from '@/lib/pods/service';
import { setPodLimit } from '@/lib/pods/limits';

const NOW = new Date('2026-11-17T12:00:00Z');
const DAY = 86_400_000;
let db: Db;
let uid = 3000;
let seq = 0;
const nm = () => `lim${++seq}x`;
const ADMIN: SessionUser = { id: 1, login: 'owner' };
const MSG = {
  n: (n: number) => `You've used all ${n} pods. Delete one to claim another.`,
  one: "You've used your 1 pod. Delete it to claim another.",
  zero: "Your account can't claim pods right now. Contact support@podu.dev.",
};

beforeAll(async () => {
  db = await createTestDb();
});

async function mkUser(over: Partial<typeof users.$inferInsert> = {}): Promise<SessionUser> {
  const id = ++uid;
  const login = `lim${id}`;
  await db.insert(users).values({ id, login, ghCreatedAt: new Date(NOW.getTime() - 400 * DAY), ...over });
  return { id, login };
}
const mkDeps = (): Deps => ({ db, dns: new FakeDnsProvider(), now: () => NOW });
const seedPods = (u: SessionUser, n: number) =>
  db.insert(pods).values(Array.from({ length: n }, () => ({ name: nm(), userId: u.id, host: 'vercel', records: { '@': { CNAME: 'cname.vercel-dns.com' } }, status: 'active' })));
const podCount = async (u: SessionUser) => (await db.select().from(pods).where(eq(pods.userId, u.id))).length;
const userRow = async (id: number) => (await db.select().from(users).where(eq(users.id, id)))[0];
const limitAudits = async (id: number) =>
  (await db.select().from(auditLog).where(eq(auditLog.action, 'set_limit'))).filter((r) => (r.after as { user?: number } | null)?.user === id);

describe('effectivePodLimit', () => {
  it('null means the default; a number is used as is (0 included)', () => {
    expect(LIMITS.podsPerUser).toBe(15);
    expect(effectivePodLimit({ podLimit: null })).toBe(LIMITS.podsPerUser);
    expect(effectivePodLimit({ podLimit: 7 })).toBe(7);
    expect(effectivePodLimit({ podLimit: 0 })).toBe(0);
  });
});

describe('claimPod with personal limits', () => {
  it('race: limit 2 with 1 pod, two parallel claims: exactly one ok and one 403', async () => {
    const u = await mkUser({ podLimit: 2, podLimitReason: 'test' });
    await seedPods(u, 1);
    const deps = mkDeps();
    const rs = await Promise.all([claimPod(deps, u, { name: nm() }), claimPod(deps, u, { name: nm() })]);
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    expect(rs.filter((r) => !r.ok)).toEqual([{ ok: false, status: 403, error: MSG.n(2) }]);
    expect(await podCount(u)).toBe(2);
  });

  it('a default user is still capped at the default', async () => {
    const u = await mkUser();
    await seedPods(u, LIMITS.podsPerUser);
    expect(await claimPod(mkDeps(), u, { name: nm() })).toEqual({ ok: false, status: 403, error: MSG.n(LIMITS.podsPerUser) });
  });

  it('a user with limit 7 can claim a 6th and a 7th pod, not an 8th', async () => {
    const u = await mkUser({ podLimit: 7, podLimitReason: 'maintainer' });
    await seedPods(u, 5);
    expect(await claimPod(mkDeps(), u, { name: nm() })).toMatchObject({ ok: true });
    expect(await claimPod(mkDeps(), u, { name: nm() })).toMatchObject({ ok: true });
    expect(await claimPod(mkDeps(), u, { name: nm() })).toEqual({ ok: false, status: 403, error: MSG.n(7) });
  });

  it('limit 0 refuses with the contact message', async () => {
    const u = await mkUser({ podLimit: 0, podLimitReason: 'abuse' });
    expect(await claimPod(mkDeps(), u, { name: nm() })).toEqual({ ok: false, status: 403, error: MSG.zero });
    expect(await podCount(u)).toBe(0);
  });

  it('limit 1 uses the singular message', async () => {
    const u = await mkUser({ podLimit: 1, podLimitReason: 'test' });
    expect(await claimPod(mkDeps(), u, { name: nm() })).toMatchObject({ ok: true });
    expect(await claimPod(mkDeps(), u, { name: nm() })).toEqual({ ok: false, status: 403, error: MSG.one });
  });

  it('a limit lowered below the current count keeps every pod and blocks new claims', async () => {
    const u = await mkUser();
    await seedPods(u, 4);
    expect(await setPodLimit(mkDeps(), ADMIN, u.id, 2, 'too many reports')).toEqual({ ok: true });
    expect(await podCount(u)).toBe(4);
    expect(await claimPod(mkDeps(), u, { name: nm() })).toEqual({ ok: false, status: 403, error: MSG.n(2) });
    expect(await podCount(u)).toBe(4);
  });
});

describe('podLimitFor', () => {
  it('returns the personal limit, the default, or the default for an unknown user', async () => {
    const a = await mkUser({ podLimit: 9, podLimitReason: 'x' });
    const b = await mkUser();
    expect(await podLimitFor(mkDeps(), a.id)).toBe(9);
    expect(await podLimitFor(mkDeps(), b.id)).toBe(LIMITS.podsPerUser);
    expect(await podLimitFor(mkDeps(), 999_999)).toBe(LIMITS.podsPerUser);
  });
  it('podLimitInfo says whether the limit is personal (never the admin reason)', async () => {
    const a = await mkUser({ podLimit: 9, podLimitReason: 'secret reason' });
    const b = await mkUser();
    const z = await mkUser({ podLimit: LIMITS.podsPerUser, podLimitReason: 'same as default' });
    expect(await podLimitInfo(mkDeps(), a.id)).toEqual({ limit: 9, personal: true });
    expect(await podLimitInfo(mkDeps(), b.id)).toEqual({ limit: LIMITS.podsPerUser, personal: false });
    expect(await podLimitInfo(mkDeps(), z.id)).toEqual({ limit: LIMITS.podsPerUser, personal: true });
    expect(await podLimitInfo(mkDeps(), 999_998)).toEqual({ limit: LIMITS.podsPerUser, personal: false });
  });
});

describe('setPodLimit', () => {
  it('sets the limit and reason and writes one set_limit audit row', async () => {
    const u = await mkUser();
    expect(await setPodLimit(mkDeps(), ADMIN, u.id, 12, '  open-source maintainer  ')).toEqual({ ok: true });
    expect(await userRow(u.id)).toMatchObject({ podLimit: 12, podLimitReason: 'open-source maintainer' });
    const rows = await limitAudits(u.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      userId: ADMIN.id,
      actor: '@owner',
      action: 'set_limit',
      podName: null,
      before: { podLimit: null },
      after: { podLimit: 12, reason: 'open-source maintainer', user: u.id },
      createdAt: NOW,
    });
  });

  it('resetting to null clears limit and reason; the reason is still required and audited', async () => {
    const u = await mkUser({ podLimit: 3, podLimitReason: 'old' });
    expect(await setPodLimit(mkDeps(), ADMIN, u.id, null, 'ab')).toMatchObject({ ok: false, status: 400 });
    expect(await setPodLimit(mkDeps(), ADMIN, u.id, null, 'back to default')).toEqual({ ok: true });
    expect(await userRow(u.id)).toMatchObject({ podLimit: null, podLimitReason: null });
    const rows = await limitAudits(u.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ before: { podLimit: 3 }, after: { podLimit: null, reason: 'back to default', user: u.id } });
  });

  it('accepts the bounds 0 and 100', async () => {
    const u = await mkUser();
    expect(await setPodLimit(mkDeps(), ADMIN, u.id, 0, 'abc')).toEqual({ ok: true });
    expect(await setPodLimit(mkDeps(), ADMIN, u.id, 100, 'x'.repeat(200))).toEqual({ ok: true });
    expect((await userRow(u.id)).podLimit).toBe(100);
  });

  it.each([
    ['-1', -1, 'valid reason'],
    ['101', 101, 'valid reason'],
    ['1.5', 1.5, 'valid reason'],
    ['NaN', Number.NaN, 'valid reason'],
    ['a short reason', 3, '  ab  '],
    ['an empty reason', 3, ''],
    ['a long reason', 3, 'x'.repeat(201)],
  ])('400 for %s, nothing written, no audit row', async (_l, limit, reason) => {
    const u = await mkUser();
    const r = await setPodLimit(mkDeps(), ADMIN, u.id, limit, reason);
    expect(r).toMatchObject({ ok: false, status: 400 });
    expect(await userRow(u.id)).toMatchObject({ podLimit: null, podLimitReason: null });
    expect(await limitAudits(u.id)).toHaveLength(0);
  });

  it('404 for an unknown user, no audit row', async () => {
    expect(await setPodLimit(mkDeps(), ADMIN, 888_888, 3, 'valid reason')).toEqual({ ok: false, status: 404, error: 'User not found.' });
    expect(await limitAudits(888_888)).toHaveLength(0);
  });

  it('one transaction: a failing audit insert rolls back the users update', async () => {
    const u = await mkUser();
    // A deps whose transaction runs the real body, then throws after it: everything inside must roll back.
    const failing: Deps = {
      ...mkDeps(),
      db: new Proxy(db, {
        get(t, p, r) {
          if (p !== 'transaction') return Reflect.get(t, p, r);
          return (fn: (tx: unknown) => Promise<unknown>) =>
            t.transaction(async (tx) => {
              await fn(tx);
              throw new Error('boom');
            });
        },
      }),
    };
    await expect(setPodLimit(failing, ADMIN, u.id, 4, 'valid reason')).rejects.toThrow('boom');
    expect(await userRow(u.id)).toMatchObject({ podLimit: null, podLimitReason: null });
    expect(await limitAudits(u.id)).toHaveLength(0);
  });
});
