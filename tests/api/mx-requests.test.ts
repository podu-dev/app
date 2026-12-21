import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import { ensureAdmin, testAdminToken } from '../helpers/admins';
import { setAdminCookie } from '../helpers/admin-cookie';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { RecordingMailer } from '@/lib/mail/types';
import { mxRequests, pods, users } from '@/db/schema';
import type { Db } from '@/db/client';

const h = vi.hoisted(() => ({ session: null as null | { user: { id: number; login: string } }, deps: null as unknown }));
vi.mock('@/auth', () => ({ auth: async () => (await import('../helpers/session')).withSignIn(h.session) }));
vi.mock('@/lib/deps', () => ({ getDeps: () => h.deps }));

import { GET, POST } from '@/app/api/mx-requests/route';
import { POST as APPROVE } from '@/app/api/admin/mx-requests/[id]/approve/route';
import { POST as REJECT } from '@/app/api/admin/mx-requests/[id]/reject/route';

const ORIGIN = 'http://localhost:3000';
const DAY = 86_400_000;
const ADMIN_ID = 77;
const REASON = 'Team email for my project';
const MAIL = [{ priority: 10, host: 'mx.zoho.eu' }];
const BAD_BODY = { error: 'Some fields are missing or invalid. Check the form and try again.' };
let db: Db;
let dns: FakeDnsProvider;
let mailer: RecordingMailer;
let uid = 9500;
let seq = 0;

async function login(id = ++uid): Promise<number> {
  await db.insert(users).values({ id, login: `m${id}`, email: `m${id}@example.com`, ghCreatedAt: new Date(Date.now() - 400 * DAY) }).onConflictDoNothing();
  h.session = { user: { id, login: `m${id}` } };
  // The browser of whoever signs in carries their own admin cookie (only an admin's matches a session row).
  setAdminCookie(testAdminToken(id));
  return id;
}
async function mkPod(userId: number, over: Partial<typeof pods.$inferInsert> = {}): Promise<string> {
  const name = `mq${++seq}x`;
  await db.insert(pods).values({ name, userId, host: 'server', records: { '@': { A: ['8.8.8.8'] } }, status: 'active', ...over });
  return name;
}
const post = (body: unknown, o: { origin?: string | null; ct?: string; raw?: string } = {}) => {
  const headers: Record<string, string> = { 'content-type': o.ct ?? 'application/json' };
  if (o.origin !== null) headers.origin = o.origin ?? ORIGIN;
  return POST(new Request(ORIGIN + '/api/mx-requests', { method: 'POST', headers, body: o.raw ?? JSON.stringify(body) }));
};
const body = (podName: string, extra: Record<string, unknown> = {}) => ({ podName, mailServers: MAIL, provider: 'Zoho Mail', reason: REASON, ...extra });
const admin = (handler: typeof APPROVE, id: number, note?: string) =>
  handler(new Request(ORIGIN + '/api/admin/x', { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: JSON.stringify(note ? { note } : {}) }), {
    params: Promise.resolve({ id: String(id) }),
  });
const openId = async (podName: string) => {
  const [p] = await db.select({ id: pods.id }).from(pods).where(eq(pods.name, podName));
  return (await db.select().from(mxRequests).where(eq(mxRequests.podId, p.id)))[0];
};

beforeAll(async () => {
  db = await createTestDb();
  await ensureAdmin(db, ADMIN_ID, `m${ADMIN_ID}`);
});
beforeEach(() => {
  mailer = new RecordingMailer();
  dns = new FakeDnsProvider();
  h.deps = { db, dns, mailer };
  h.session = null;
  vi.stubEnv('PRELAUNCH', '');
  vi.stubEnv('MAIL_ADMIN_TO', 'admin@podu.dev');
  delete process.env.AUTH_URL;
});
afterEach(() => vi.unstubAllEnvs());

describe('POST /api/mx-requests', () => {
  it('401 without a session; 403 on CSRF; nothing stored', async () => {
    expect((await post(body('x1x'))).status).toBe(401);
    const id = await login();
    const podName = await mkPod(id);
    for (const o of [{ origin: 'https://evil.example' }, { origin: null }, { ct: 'text/plain' }]) {
      const r = await post(body(podName), o);
      expect(r.status).toBe(403);
      expect(await r.json()).toEqual({ error: 'Request blocked.' });
    }
    expect(await openId(podName)).toBeUndefined();
  });

  it('201 {ok:true}: stored and the admin is mailed; nothing written to DNS', async () => {
    const id = await login();
    const podName = await mkPod(id);
    const r = await post(body(podName));
    expect(r.status).toBe(201);
    expect(await r.json()).toEqual({ ok: true });
    expect(await openId(podName)).toMatchObject({ status: 'open', mailServers: MAIL, provider: 'Zoho Mail' });
    expect(mailer.sent).toHaveLength(1);
    expect(dns.calls).toEqual([]);
  });

  it('service errors pass through: 400 CNAME pod, 409 second open request, 404 not mine', async () => {
    const id = await login();
    const cname = await mkPod(id, { host: 'vercel', records: { '@': { CNAME: 'cname.vercel-dns.com' } } });
    const onCname = await post(body(cname));
    expect(onCname.status).toBe(400);
    expect(await onCname.json()).toEqual({ error: "Email (MX) records sit next to A records only. Point this pod at your server's IPv4 address first, then ask." });
    const podName = await mkPod(id);
    expect((await post(body(podName))).status).toBe(201);
    const again = await post(body(podName));
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: 'This pod already has an open request.' });
    await login();
    const theirs = await post(body(podName));
    expect(theirs.status).toBe(404);
    expect(await theirs.json()).toEqual({ error: 'Pod not found.' });
  });

  it.each([
    ['missing fields', { podName: 'x1x' }],
    ['mail servers not a list', body('x1x', { mailServers: 'mx.zoho.eu' })],
    ['a priority as text', body('x1x', { mailServers: [{ priority: '10', host: 'mx.zoho.eu' }] })],
    ['more than 10 entries', body('x1x', { mailServers: Array.from({ length: 11 }, (_, i) => ({ priority: i, host: `m${i}.example.com` })) })],
  ])('400 on a bad body (%s)', async (_k, b) => {
    await login();
    const r = await post(b);
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual(BAD_BODY);
  });

  it('400 on invalid JSON and 413 over 16 KB', async () => {
    await login();
    expect((await post(null, { raw: '{nope' })).status).toBe(400);
    expect((await post(body('x1x', { reason: 'x'.repeat(17_000) }))).status).toBe(413);
  });

  it('PRELAUNCH=1 (early access): a non-admin gets 503 (email opens on launch day) and nothing is stored; an admin gets through', async () => {
    const id = await login();
    const podName = await mkPod(id);
    vi.stubEnv('PRELAUNCH', '1');
    const r = await post(body(podName));
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ error: 'Email (MX) requests open on 9 February 2027.' });
    expect(await openId(podName)).toBeUndefined();
    await ensureAdmin(db, id);
    expect((await post(body(podName))).status).toBe(201);
  });
});

describe('GET /api/mx-requests', () => {
  it('401 without a session; my requests with no-store', async () => {
    expect((await GET()).status).toBe(401);
    const id = await login();
    const podName = await mkPod(id);
    await post(body(podName));
    const r = await GET();
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(await r.json()).toEqual({ requests: [expect.objectContaining({ podName, mailServers: MAIL, provider: 'Zoho Mail', status: 'open' })] });
  });
  it('PRELAUNCH=1: a non-admin can still list their own requests (only POST waits for launch day)', async () => {
    const id = await login();
    const podName = await mkPod(id);
    await post(body(podName));
    vi.stubEnv('PRELAUNCH', '1');
    const r = await GET();
    expect(r.status).toBe(200);
    expect((await r.json()).requests).toEqual([expect.objectContaining({ podName, status: 'open' })]);
  });
});

describe('request, then the admin decides over HTTP', () => {
  it('approve: the MX records reach the DNS provider and the owner sees the request approved', async () => {
    const id = await login();
    const podName = await mkPod(id);
    await post(body(podName));
    const req = await openId(podName);
    await login(ADMIN_ID);
    const r = await admin(APPROVE, req.id);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, status: 'active' });
    expect(dns.sets.filter((s) => s.type === 'MX')).toEqual([expect.objectContaining({ relativeName: podName, values: ['10 mx.zoho.eu'] })]);
    h.session = { user: { id, login: `m${id}` } };
    expect((await (await GET()).json()).requests).toEqual([expect.objectContaining({ podName, status: 'approved' })]);
  });

  it('refuse: nothing reaches DNS and the owner sees the reason', async () => {
    const id = await login();
    const podName = await mkPod(id);
    await post(body(podName));
    const req = await openId(podName);
    await login(ADMIN_ID);
    expect((await admin(REJECT, req.id, 'Mail servers do not answer')).status).toBe(200);
    expect(dns.calls).toEqual([]);
    h.session = { user: { id, login: `m${id}` } };
    expect((await (await GET()).json()).requests).toEqual([expect.objectContaining({ podName, status: 'rejected', decisionNote: 'Mail servers do not answer' })]);
  });

  it('a non-admin gets 404 from the decision routes and nothing changes', async () => {
    const id = await login();
    const podName = await mkPod(id);
    await post(body(podName));
    const req = await openId(podName);
    expect((await admin(APPROVE, req.id)).status).toBe(404);
    expect((await openId(podName)).status).toBe('open');
  });
});
