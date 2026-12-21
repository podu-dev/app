/**
 * Adversarial checks for the pod page backend: data that must never reach the owner's pod page, and
 * Check now answers that must not tell someone else's pod from no pod.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '../helpers/db';
import { auditLog, pods, rateLimits, users } from '@/db/schema';
import type { Db } from '@/db/client';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { getMyPodDetail } from '@/lib/pods/detail';

const h = vi.hoisted(() => ({
  session: null as null | { user: { id: number; login: string } },
  deps: null as unknown,
  now: new Date('2026-11-23T10:00:00.000Z'),
}));
vi.mock('@/auth', () => ({ auth: async () => (await import('../helpers/session')).withSignIn(h.session) }));
vi.mock('@/lib/deps', () => ({ getDeps: () => h.deps }));

import { POST } from '@/app/api/pods/[name]/check/route';

const DAY = 86_400_000;
const ORIGIN = 'http://localhost:3000';
const OWNER = { id: 7701, login: 'owner-77' };
const OTHER = { id: 7702, login: 'secret-previous-owner' };
const ADMIN = { id: 7703, login: 'hidden-admin-login' };
let db: Db;

beforeAll(async () => {
  db = await createTestDb();
  await db.insert(users).values([OWNER, OTHER, ADMIN].map((u) => ({ ...u, ghCreatedAt: new Date('2020-01-01') })));
  h.deps = { db, dns: new FakeDnsProvider(), now: () => h.now };
});
beforeEach(() => {
  h.session = null;
  delete process.env.AUTH_URL;
  vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('no network in tests'))));
});
afterEach(() => vi.unstubAllGlobals());

const post = (name: string) =>
  POST(new Request(`${ORIGIN}/api/pods/${name}/check`, { method: 'POST', headers: { origin: ORIGIN } }), { params: Promise.resolve({ name }) });

describe('pod page detail never carries other people, admin notes or provider text', () => {
  it('a reclaimed name: previous owner rows, admin login and notes, raw errors all absent from the whole payload', async () => {
    const created = new Date(h.now.getTime() - 2 * DAY);
    await db.insert(pods).values({
      name: 'reused',
      userId: OWNER.id,
      host: 'vercel',
      status: 'pending',
      records: { '@': { CNAME: 'owner.vercel.app' } },
      dnsError: 'permanent: HTTP 422 from https://spaceship.dev/api/v1/dns/records/podu.dev key=SUPERSECRET',
      createdAt: created,
    });
    await db.insert(auditLog).values([
      // Previous lifetime of the name.
      { userId: OTHER.id, actor: OTHER.login, action: 'claim', podName: 'reused', after: { records: { '@': { CNAME: 'old-owner.example.com' } } }, createdAt: new Date(created.getTime() - 5 * DAY) },
      // Admin action in this lifetime with a private note and the admin's login in the JSON.
      { userId: ADMIN.id, actor: ADMIN.login, action: 'takedown', podName: 'reused', before: { note: 'PRIVATE-ADMIN-NOTE' }, after: { reason: 'report', note: 'PRIVATE-ADMIN-NOTE', by: ADMIN.login }, createdAt: new Date(created.getTime() + DAY) },
      { userId: ADMIN.id, actor: ADMIN.login, action: 'restore', podName: 'reused', after: { note: 'PRIVATE-ADMIN-NOTE' }, createdAt: new Date(created.getTime() + DAY + 1000) },
      // A row in this lifetime written by another user (should never happen, but must not show if it does).
      { userId: OTHER.id, actor: OTHER.login, action: 'update', podName: 'reused', after: { host: 'x', records: { '@': { CNAME: 'other-user-target.example.com' } } }, createdAt: new Date(created.getTime() + 2000) },
      // Provider error text in a failed update.
      { userId: OWNER.id, actor: OWNER.login, action: 'update_failed', podName: 'reused', after: { error: 'RAW-PROVIDER-ERROR key=SUPERSECRET' }, createdAt: new Date(created.getTime() + 3000) },
    ]);
    const d = await getMyPodDetail(h.deps as never, OWNER, 'reused', { journaled: false });
    expect(d).not.toBeNull();
    const payload = JSON.stringify(d);
    for (const leak of [OTHER.login, ADMIN.login, 'PRIVATE-ADMIN-NOTE', 'SUPERSECRET', 'RAW-PROVIDER-ERROR', 'spaceship.dev', 'old-owner.example.com', 'other-user-target']) {
      expect(payload, leak).not.toContain(leak);
    }
    expect(d!.activity.map((a) => a.actor).sort()).toEqual(['Podu admin', 'Podu admin', 'You']);
  });
});

describe('Check now: another user\'s pod in any state looks exactly like no pod', () => {
  it('reserved, suspended and deleting pods of someone else answer 404 with the same body; no per-pod bucket is touched', async () => {
    const states: Partial<typeof pods.$inferInsert>[] = [
      { host: null, status: 'reserved', records: {}, reservedUntil: new Date(h.now.getTime() + 5 * DAY) },
      { status: 'suspended' },
      { status: 'deleting' },
      { status: 'pending' },
    ];
    const names: string[] = [];
    for (const [i, s] of states.entries()) {
      const name = `others-${i}`;
      await db.insert(pods).values({ name, userId: OTHER.id, host: 'vercel', status: 'active', records: { '@': { CNAME: 'x.vercel.app' } }, ...s });
      names.push(name);
    }
    h.session = { user: OWNER };
    const none = await post('no-such-pod-77');
    const noneBody = await none.text();
    for (const name of names) {
      const r = await post(name);
      expect(r.status, name).toBe(404);
      expect(await r.text(), name).toBe(noneBody);
      expect(r.headers.get('retry-after')).toBeNull();
    }
    const buckets = (await db.select({ bucket: rateLimits.bucket }).from(rateLimits)).map((r) => r.bucket);
    expect(buckets.some((b) => b.startsWith('pod-check-pod'))).toBe(false);
  });

  it("an upper-case or padded name reaches the owner's own pod; nothing else is probed", async () => {
    await db.insert(pods).values({ name: 'mine-77', userId: OWNER.id, host: 'vercel', status: 'active', records: { '@': { CNAME: 'x.vercel.app' } } });
    h.session = { user: OWNER };
    const f = vi.fn(async (...[input]: [string | URL | Request, RequestInit?]) => {
      const url = String(input);
      if (url.startsWith('https://cloudflare-dns.com/')) return new Response(JSON.stringify({ Status: 0, Answer: [{ type: 1 }] }));
      return new Response(null, { status: 200 });
    });
    vi.stubGlobal('fetch', f);
    const r = await post('MINE-77');
    expect(r.status).toBe(200);
    const hosts = f.mock.calls.map(([u]) => new URL(String(u)).hostname);
    expect(new Set(hosts)).toEqual(new Set(['cloudflare-dns.com', 'mine-77.podu.dev']));
    for (const [u, init] of f.mock.calls) if (!String(u).startsWith('https://cloudflare-dns.com/')) expect(init?.redirect).toBe('manual');
  });
});
