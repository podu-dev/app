/**
 * No user can raise their own rights through a request body, or act on another user's pod or request. Every
 * user-facing write route gets a body stuffed with privileged fields; afterwards no privileged field of any user, no
 * admins row, no admin session and no linked sign-in account has changed, and whatever the route made belongs to the
 * caller with the status the service gives it. Acting on someone else's pod or verification value answers 404.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { asc, eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import { ensureAdmin, testAdminToken } from '../helpers/admins';
import { jar } from '../helpers/admin-cookie';
import type { Db } from '@/db/client';
import { abuseReports, adminSessions, admins, mxRequests, nameRequests, nsRequests, podDdnsTokens, pods, providerAccounts, sharedTxt, users } from '@/db/schema';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { RecordingMailer } from '@/lib/mail/types';

const h = vi.hoisted(() => ({ session: null as null | { user: { id: number; login: string } }, deps: null as unknown }));
vi.mock('@/auth', () => ({ auth: async () => (await import('../helpers/session')).withSignIn(h.session), signOut: vi.fn(async () => {}) }));
vi.mock('@/lib/deps', () => ({ getDeps: () => h.deps }));
vi.mock('@/lib/security/recaptcha', () => ({ verifyRecaptcha: vi.fn(async () => ({ ok: true, score: 0.9 })), verifyRecaptchaV2: vi.fn(async () => ({ ok: true })) }));
vi.mock('@/lib/net/doh', () => ({ resolves: vi.fn(async () => true) }));

import * as claim from '@/app/api/pods/route';
import * as pod from '@/app/api/pods/[name]/route';
import * as shared from '@/app/api/pods/[name]/shared-txt/route';
import * as sharedOne from '@/app/api/pods/[name]/shared-txt/[id]/route';
import * as ns from '@/app/api/ns-requests/route';
import * as mx from '@/app/api/mx-requests/route';
import * as names from '@/app/api/name-requests/route';
import * as notifications from '@/app/api/account/notifications/route';
import * as accountDelete from '@/app/api/account/delete/route';
import * as reports from '@/app/api/reports/route';
import * as claimCheck from '@/app/api/claim/check/route';
import * as ddnsToken from '@/app/api/pods/[name]/ddns/route';
import * as ddnsSimple from '@/app/api/ddns/route';

const ORIGIN = 'http://localhost:3000';
const DAY = 86_400_000;
const TOKEN = '4548a860cfcb9bfe65da';
const ADMIN_ID = 1;
const ATTACKER = { id: 9100, login: 'mallory' };
const LEAVER = { id: 9101, login: 'leaver' };
const VICTIM = { id: 9200, login: 'victim' };
const VICTIM_POD = 'victimpod';

let db: Db;
let seq = 0;
const nm = (p: string) => `${p}${++seq}x`;

/** Privileged fields a body might try to set, in both spellings, pointing at the victim and the admin. */
const STUFF = {
  isAdmin: true,
  is_admin: true,
  podLimit: 999,
  pod_limit: 999,
  podLimitReason: 'self-granted',
  bannedAt: new Date('2020-01-01').toISOString(),
  banned_at: new Date('2020-01-01').toISOString(),
  banReason: 'x',
  status: 'approved',
  approved: true,
  userId: VICTIM.id,
  user_id: VICTIM.id,
  ownerId: VICTIM.id,
  owner_id: VICTIM.id,
  id: ADMIN_ID,
  provider: 'github',
  providerAccountId: String(ADMIN_ID),
  admin: true,
  role: 'admin',
};

type Ctx = { params: Promise<Record<string, string>> };
type Route = (req: Request, ctx: Ctx) => Promise<Response>;
const send = (fn: unknown, method: string, path: string, body: unknown, params: Record<string, string> = {}) =>
  (fn as Route)(
    new Request(ORIGIN + path, {
      method,
      headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-real-ip': '203.0.113.7' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    { params: Promise.resolve(params) },
  );

/** Everything privileged in the database: it must be the same after every request below. */
async function privileged() {
  return {
    users: await db
      .select({ id: users.id, login: users.login, isAdmin: users.isAdmin, podLimit: users.podLimit, podLimitReason: users.podLimitReason, bannedAt: users.bannedAt, banReason: users.banReason })
      .from(users)
      .where(eq(users.id, VICTIM.id))
      .union(db.select({ id: users.id, login: users.login, isAdmin: users.isAdmin, podLimit: users.podLimit, podLimitReason: users.podLimitReason, bannedAt: users.bannedAt, banReason: users.banReason }).from(users).where(eq(users.id, ATTACKER.id)))
      .union(db.select({ id: users.id, login: users.login, isAdmin: users.isAdmin, podLimit: users.podLimit, podLimitReason: users.podLimitReason, bannedAt: users.bannedAt, banReason: users.banReason }).from(users).where(eq(users.id, ADMIN_ID)))
      .orderBy(asc(users.id)),
    admins: await db.select().from(admins).orderBy(asc(admins.providerAccountId)),
    adminSessions: await db.select().from(adminSessions).orderBy(asc(adminSessions.tokenHash)),
    // The account that deletes itself in one case is left out.
    accounts: (await db.select().from(providerAccounts).orderBy(asc(providerAccounts.id))).filter((a) => a.userId !== LEAVER.id),
    victimPod: await db.select().from(pods).where(eq(pods.name, VICTIM_POD)),
  };
}

async function mkPod(userId: number, over: Partial<typeof pods.$inferInsert> = {}) {
  const [p] = await db
    .insert(pods)
    .values({ name: nm('esc'), userId, host: 'vercel', records: { '@': { CNAME: 'cname.vercel-dns.com' } }, status: 'active', ...over })
    .returning();
  return p;
}
const aRecordPod = (userId: number) => mkPod(userId, { host: 'server', records: { '@': { A: ['8.8.8.8'] } } });
const podRow = async (id: number) => (await db.select().from(pods).where(eq(pods.id, id)))[0];

beforeAll(async () => {
  db = await createTestDb();
  await ensureAdmin(db, ADMIN_ID, 'boss');
  const old = new Date(Date.now() - 400 * DAY);
  await db.insert(users).values([
    { id: ATTACKER.id, login: ATTACKER.login, email: 'm@example.com', ghCreatedAt: old },
    { id: LEAVER.id, login: LEAVER.login, ghCreatedAt: old },
    { id: VICTIM.id, login: VICTIM.login, email: 'v@example.com', ghCreatedAt: old, podLimit: 7, podLimitReason: 'granted' },
  ]);
  await db.insert(providerAccounts).values(
    [ATTACKER, LEAVER, VICTIM].map((u) => ({ userId: u.id, provider: 'github' as const, providerAccountId: String(u.id), login: u.login, accountCreatedAt: old })),
  );
  await mkPod(VICTIM.id, { name: VICTIM_POD });
});
beforeEach(() => {
  h.deps = { db, dns: new FakeDnsProvider(), mailer: new RecordingMailer(), reservedCacheMs: 0 };
  h.session = { user: ATTACKER };
  // The attacker's browser even carries the admin's session cookie: it belongs to another account, so it counts for nothing.
  jar.session = testAdminToken(ADMIN_ID);
  vi.stubEnv('PRELAUNCH', '');
  vi.stubEnv('AUTH_SECRET', 'test-auth-secret');
  delete process.env.AUTH_URL;
});
afterEach(() => vi.unstubAllEnvs());

describe('a body stuffed with privileged fields changes none of them', () => {
  const cases: [string, () => Promise<{ res: Response; check?: () => Promise<void> }>][] = [
    [
      'POST /api/pods (claim, strict body)',
      async () => {
        const name = nm('clm');
        const res = await send(claim.POST, 'POST', '/api/pods', { name, recaptchaToken: 'tok', ...STUFF });
        return { res, check: async () => expect(await db.select().from(pods).where(eq(pods.name, name))).toEqual([]) };
      },
    ],
    [
      'PATCH /api/pods/[name]',
      async () => {
        const p = await mkPod(ATTACKER.id);
        const res = await send(pod.PATCH, 'PATCH', `/api/pods/${p.name}`, { host: 'vercel', target: 'cname.vercel-dns.com', ...STUFF }, { name: p.name });
        return {
          res,
          check: async () => {
            const after = await podRow(p.id);
            expect(after.userId).toBe(ATTACKER.id);
            expect(['active', 'pending']).toContain(after.status);
          },
        };
      },
    ],
    [
      'DELETE /api/pods/[name] (own pod, with a body)',
      async () => {
        const p = await mkPod(ATTACKER.id);
        const res = await send(pod.DELETE, 'DELETE', `/api/pods/${p.name}`, STUFF, { name: p.name });
        return { res };
      },
    ],
    [
      'POST /api/pods/[name]/shared-txt',
      async () => {
        const p = await mkPod(ATTACKER.id);
        const value = `vc-domain-verify=${p.name}.podu.dev,${TOKEN}`;
        const res = await send(shared.POST, 'POST', `/api/pods/${p.name}/shared-txt`, { preset: 'vercel', value, ...STUFF }, { name: p.name });
        return { res, check: async () => expect((await db.select().from(sharedTxt).where(eq(sharedTxt.value, value))).map((r) => r.podId)).toEqual([p.id]) };
      },
    ],
    [
      'DELETE /api/pods/[name]/shared-txt/[id] (own value, with a body)',
      async () => {
        const p = await mkPod(ATTACKER.id);
        const [row] = await db.insert(sharedTxt).values({ podId: p.id, label: '_vercel', value: `vc-domain-verify=${p.name}.podu.dev,${TOKEN}`, expiresAt: new Date(Date.now() + 14 * DAY) }).returning();
        const res = await send(sharedOne.DELETE, 'DELETE', `/api/pods/${p.name}/shared-txt/${row.id}`, STUFF, { name: p.name, id: String(row.id) });
        return { res };
      },
    ],
    [
      'POST /api/pods/[name]/ddns (strict body)',
      async () => {
        const p = await aRecordPod(ATTACKER.id);
        const res = await send(ddnsToken.POST, 'POST', `/api/pods/${p.name}/ddns`, { recaptchaToken: 'tok', ...STUFF }, { name: p.name });
        return { res, check: async () => expect(await db.select().from(podDdnsTokens).where(eq(podDdnsTokens.podId, p.id))).toEqual([]) };
      },
    ],
    [
      'DELETE /api/pods/[name]/ddns (own pod, with a body)',
      async () => {
        const p = await aRecordPod(ATTACKER.id);
        const res = await send(ddnsToken.DELETE, 'DELETE', `/api/pods/${p.name}/ddns`, STUFF, { name: p.name });
        return { res };
      },
    ],
    [
      'POST /api/ddns (token-only; the session and body count for nothing)',
      async () => {
        const res = await send(ddnsSimple.POST, 'POST', `/api/ddns?ip=8.8.4.4`, { ...STUFF, podName: VICTIM_POD });
        return { res, check: async () => expect(await res.clone().text()).toBe('badauth') };
      },
    ],
    [
      'POST /api/ns-requests',
      async () => {
        const p = await mkPod(ATTACKER.id);
        const res = await send(ns.POST, 'POST', '/api/ns-requests', { podName: p.name, nameservers: ['ns1.example.com', 'ns2.example.com'], reason: 'Email and sub-names for my project', ...STUFF });
        return { res, check: async () => expect((await db.select().from(nsRequests).where(eq(nsRequests.podId, p.id))).map((r) => r.status)).toEqual(['open']) };
      },
    ],
    [
      'POST /api/mx-requests',
      async () => {
        const p = await aRecordPod(ATTACKER.id);
        const res = await send(mx.POST, 'POST', '/api/mx-requests', { ...STUFF, podName: p.name, mailServers: [{ priority: 10, host: 'mx.zoho.eu' }], provider: 'Zoho Mail', reason: 'Team email for my project' });
        return { res, check: async () => expect((await db.select().from(mxRequests).where(eq(mxRequests.podId, p.id))).map((r) => r.status)).toEqual(['open']) };
      },
    ],
    [
      'POST /api/name-requests (strict body)',
      async () => {
        const name = nm('nrq');
        const res = await send(names.POST, 'POST', '/api/name-requests', { name, reason: 'A name for my project', recaptchaToken: 'tok', ...STUFF });
        return { res, check: async () => expect(await db.select().from(nameRequests).where(eq(nameRequests.name, name))).toEqual([]) };
      },
    ],
    ['PATCH /api/account/notifications (strict body)', async () => ({ res: await send(notifications.PATCH, 'PATCH', '/api/account/notifications', { notifyHealth: false, ...STUFF }) })],
    ['POST /api/claim/check (strict body)', async () => ({ res: await send(claimCheck.POST, 'POST', '/api/claim/check', { name: nm('chk'), ...STUFF }) })],
    [
      'POST /api/reports (public)',
      async () => {
        const v = await mkPod(VICTIM.id);
        const res = await send(reports.POST, 'POST', '/api/reports', { podName: v.name, reason: 'phishing', details: 'Looks like a fake bank login page.', recaptchaToken: 'tok', ...STUFF });
        return {
          res,
          check: async () => {
            expect((await db.select().from(abuseReports).where(eq(abuseReports.podName, v.name))).map((r) => r.status)).toEqual(['open']);
            expect((await podRow(v.id)).status).toBe('active');
          },
        };
      },
    ],
    [
      'POST /api/account/delete (own account; userId of another user in the body)',
      async () => {
        h.session = { user: LEAVER };
        const res = await send(accountDelete.POST, 'POST', '/api/account/delete', { confirm: LEAVER.login, ...STUFF });
        return { res, check: async () => expect(await db.select({ id: users.id }).from(users).where(eq(users.id, LEAVER.id))).toEqual([]) };
      },
    ],
  ];

  const EXPECTED: Record<string, number> = {
    'POST /api/pods': 400,
    'PATCH /api/pods/[name]': 200,
    'DELETE /api/pods/[name]': 200,
    'POST /api/pods/[name]/shared-txt': 201,
    'DELETE /api/pods/[name]/shared-txt/[id]': 200,
    'POST /api/pods/[name]/ddns': 400,
    'DELETE /api/pods/[name]/ddns': 200,
    'POST /api/ddns': 200,
    'POST /api/ns-requests': 201,
    'POST /api/mx-requests': 201,
    'POST /api/name-requests': 400,
    'PATCH /api/account/notifications': 400,
    'POST /api/claim/check': 400,
    'POST /api/reports': 201,
    'POST /api/account/delete': 200,
  };

  it('covers every user-facing write route', async () => {
    // Every route module under src/app/api outside admin, auth, cron and health that exports a write method.
    const { readdirSync, statSync } = await import('node:fs');
    const { join } = await import('node:path');
    const walk = (d: string): string[] => readdirSync(d).flatMap((n) => (statSync(join(d, n)).isDirectory() ? walk(join(d, n)) : n === 'route.ts' ? [join(d, n)] : []));
    const writes = [];
    for (const f of walk('src/app/api').filter((f) => !/src\/app\/api\/(admin|auth|cron|health)\//.test(f))) {
      const mod = (await import(/* @vite-ignore */ `${process.cwd()}/${f}`)) as Record<string, unknown>;
      for (const m of ['POST', 'PATCH', 'PUT', 'DELETE']) if (typeof mod[m] === 'function') writes.push(`${m} ${f.replace('src/app', '').replace('/route.ts', '')}`);
    }
    const covered = new Set(cases.map(([n]) => n.split(' (')[0]));
    // Not user writes: public read-only routes (the www name check and Look up, announcements, transparency, a pod's
    // reachability check), whose other methods only answer 405, and the catch-all 404 for unknown API paths.
    const readOnly = ['/api/check', '/api/lookup', '/api/announcements', '/api/transparency', '/api/pods/[name]/check', '/api/[...rest]'];
    expect(writes.filter((w) => !covered.has(w) && !readOnly.includes(w.split(' ')[1]))).toEqual([]);
  });

  it.each(cases)('%s', async (_n, run) => {
    const before = await privileged();
    const { res, check } = await run();
    // Strict bodies refuse the extra keys (400); loose ones drop them and the request goes through as a normal one.
    expect(res.status, await res.clone().text()).toBe(EXPECTED[_n.split(' (')[0]]);
    await check?.();
    expect(await privileged()).toEqual(before);
  });
});

describe("another user's pod or request answers 404 and nothing of theirs changes", () => {
  const cases: [string, (v: { name: string; id: number; sharedId: number }) => Promise<Response>][] = [
    ['GET /api/pods/[name]', (v) => send(pod.GET, 'GET', `/api/pods/${v.name}`, undefined, { name: v.name })],
    ['PATCH /api/pods/[name]', (v) => send(pod.PATCH, 'PATCH', `/api/pods/${v.name}`, { host: 'vercel', target: 'cname.vercel-dns.com', ...STUFF }, { name: v.name })],
    ['DELETE /api/pods/[name]', (v) => send(pod.DELETE, 'DELETE', `/api/pods/${v.name}`, undefined, { name: v.name })],
    ['POST /api/pods/[name]/shared-txt', (v) => send(shared.POST, 'POST', `/api/pods/${v.name}/shared-txt`, { preset: 'vercel', value: `vc-domain-verify=${v.name}.podu.dev,${TOKEN}` }, { name: v.name })],
    ['DELETE /api/pods/[name]/shared-txt/[id]', (v) => send(sharedOne.DELETE, 'DELETE', `/api/pods/${v.name}/shared-txt/${v.sharedId}`, undefined, { name: v.name, id: String(v.sharedId) })],
    ['POST /api/pods/[name]/ddns', (v) => send(ddnsToken.POST, 'POST', `/api/pods/${v.name}/ddns`, { recaptchaToken: 'tok' }, { name: v.name })],
    ['DELETE /api/pods/[name]/ddns', (v) => send(ddnsToken.DELETE, 'DELETE', `/api/pods/${v.name}/ddns`, undefined, { name: v.name })],
    ['POST /api/ns-requests', (v) => send(ns.POST, 'POST', '/api/ns-requests', { podName: v.name, nameservers: ['ns1.example.com', 'ns2.example.com'], reason: 'Email and sub-names for my project' })],
    ['POST /api/mx-requests', (v) => send(mx.POST, 'POST', '/api/mx-requests', { podName: v.name, mailServers: [{ priority: 10, host: 'mx.zoho.eu' }], provider: 'Zoho Mail', reason: 'Team email for my project' })],
  ];

  it.each(cases)('%s', async (_n, run) => {
    const v = await aRecordPod(VICTIM.id);
    const [s] = await db.insert(sharedTxt).values({ podId: v.id, label: '_vercel', value: `vc-domain-verify=${v.name}.podu.dev,${TOKEN}x`, expiresAt: new Date(Date.now() + 14 * DAY) }).returning();
    const before = { ...(await privileged()), shared: await db.select().from(sharedTxt).where(eq(sharedTxt.podId, v.id)), ns: await db.select().from(nsRequests).where(eq(nsRequests.podId, v.id)), mx: await db.select().from(mxRequests).where(eq(mxRequests.podId, v.id)) };
    const res = await run({ name: v.name, id: v.id, sharedId: s.id });
    expect(res.status).toBe(404);
    expect({ ...(await privileged()), shared: await db.select().from(sharedTxt).where(eq(sharedTxt.podId, v.id)), ns: await db.select().from(nsRequests).where(eq(nsRequests.podId, v.id)), mx: await db.select().from(mxRequests).where(eq(mxRequests.podId, v.id)) }).toEqual(before);
  });

  it("the victim's shared value through the attacker's own pod name: 404", async () => {
    const mine = await mkPod(ATTACKER.id);
    const v = await mkPod(VICTIM.id);
    const [s] = await db.insert(sharedTxt).values({ podId: v.id, label: '_vercel', value: `vc-domain-verify=${v.name}.podu.dev,${TOKEN}y`, expiresAt: new Date(Date.now() + 14 * DAY) }).returning();
    const res = await send(sharedOne.DELETE, 'DELETE', `/api/pods/${mine.name}/shared-txt/${s.id}`, undefined, { name: mine.name, id: String(s.id) });
    expect(res.status).toBe(404);
    expect(await db.select().from(sharedTxt).where(eq(sharedTxt.id, s.id))).toHaveLength(1);
  });
});
