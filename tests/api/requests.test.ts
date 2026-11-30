import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import { ensureAdmin } from '../helpers/admins';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { RecordingMailer } from '@/lib/mail/types';
import { nameRequests, nsRequests, pods, users } from '@/db/schema';
import type { Db } from '@/db/client';

const h = vi.hoisted(() => ({
  session: null as null | { user: { id: number; login: string } },
  deps: null as unknown,
  recaptcha: { ok: true, score: 0.9 } as { ok: boolean; score: number; lowScore?: true },
  recaptchaV2: { ok: true },
  resolves: true,
}));
vi.mock('@/auth', () => ({ auth: async () => (await import('../helpers/session')).withSignIn(h.session) }));
vi.mock('@/lib/deps', () => ({ getDeps: () => h.deps }));
vi.mock('@/lib/security/recaptcha', () => ({ verifyRecaptcha: vi.fn(async () => h.recaptcha), verifyRecaptchaV2: vi.fn(async () => h.recaptchaV2) }));
vi.mock('@/lib/net/doh', () => ({ resolves: vi.fn(async () => h.resolves) }));

import { GET as NS_GET, POST as NS_POST } from '@/app/api/ns-requests/route';
import { GET as NAME_GET, POST as NAME_POST } from '@/app/api/name-requests/route';
import { verifyRecaptcha, verifyRecaptchaV2 } from '@/lib/security/recaptcha';
import { issueChallenge, verifyChallenge } from '@/lib/security/challenge';
import { resolves } from '@/lib/net/doh';

const ORIGIN = 'http://localhost:3000';
const DAY = 86_400_000;
const REASON = 'Email and sub-names for my project';
const NS = ['ns1.example.com', 'ns2.example.com'];
const HUMAN_FAIL = { error: "Please try again — we couldn't confirm you're human." };
let db: Db;
let mailer: RecordingMailer;
let uid = 9000;
let seq = 0;
const two = () => {
  const i = seq++;
  return `${'abcdefghijklmnopqrstuvwxyz'[Math.floor(i / 10) % 26]}${i % 10}`;
};

async function login(): Promise<number> {
  const id = ++uid;
  await db.insert(users).values({ id, login: `r${id}`, ghCreatedAt: new Date(Date.now() - 400 * DAY) });
  h.session = { user: { id, login: `r${id}` } };
  return id;
}
async function mkPod(userId: number): Promise<string> {
  const name = `rq${++seq}x`;
  await db.insert(pods).values({ name, userId, host: 'vercel', records: { '@': { CNAME: 'cname.vercel-dns.com' } }, status: 'active' });
  return name;
}
const req = (method: string, path: string, o: { body?: unknown; raw?: string; origin?: string | null; ct?: string | null } = {}) => {
  const headers: Record<string, string> = {};
  if (o.origin !== null) headers.origin = o.origin ?? ORIGIN;
  if (o.ct !== null && method === 'POST') headers['content-type'] = o.ct ?? 'application/json';
  const raw = o.raw ?? (o.body === undefined ? undefined : JSON.stringify(o.body));
  return new Request(ORIGIN + path, { method, headers, body: raw });
};
const postNs = (body: unknown, o = {}) => NS_POST(req('POST', '/api/ns-requests', { body, ...o }));
const nameBody = (name: string, extra: Record<string, unknown> = {}) => ({ name, reason: REASON, recaptchaToken: 'tok', ...extra });
const postName = (body: unknown, o = {}) => NAME_POST(req('POST', '/api/name-requests', { body, ...o }));

beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(() => {
  mailer = new RecordingMailer();
  h.deps = { db, dns: new FakeDnsProvider(), mailer, reservedCacheMs: 0 };
  h.session = null;
  h.recaptcha = { ok: true, score: 0.9 };
  h.recaptchaV2 = { ok: true };
  h.resolves = true;
  vi.mocked(verifyRecaptcha).mockClear();
  vi.mocked(verifyRecaptchaV2).mockClear();
  vi.mocked(resolves).mockClear();
  vi.stubEnv('AUTH_SECRET', 'test-auth-secret');
  vi.stubEnv('PRELAUNCH', '');
  vi.stubEnv('MAIL_ADMIN_TO', 'admin@podu.dev');
  delete process.env.AUTH_URL;
});
afterEach(() => vi.unstubAllEnvs());

describe('POST /api/ns-requests', () => {
  it('401 without a session', async () => {
    const r = await postNs({ podName: 'x1x', nameservers: NS, reason: REASON });
    expect(r.status).toBe(401);
    expect(await r.json()).toEqual({ error: 'Sign in first.' });
  });

  it('403 CSRF: wrong or missing Origin, wrong content type; nothing stored', async () => {
    const id = await login();
    const podName = await mkPod(id);
    for (const o of [{ origin: 'https://evil.example' }, { origin: null }, { ct: 'text/plain' }]) {
      const r = await postNs({ podName, nameservers: NS, reason: REASON }, o);
      expect(r.status).toBe(403);
      expect(await r.json()).toEqual({ error: 'Request blocked.' });
    }
    expect(await db.select().from(nsRequests)).toHaveLength(0);
  });

  it('201 {ok:true}: stored, DoH asked for each nameserver, admin mailed', async () => {
    const id = await login();
    const podName = await mkPod(id);
    const r = await postNs({ podName, nameservers: NS, reason: REASON });
    expect(r.status).toBe(201);
    expect(await r.json()).toEqual({ ok: true });
    expect(vi.mocked(resolves).mock.calls.map((c) => c[0])).toEqual(NS);
    const [p] = await db.select().from(pods).where(eq(pods.name, podName));
    expect(await db.select().from(nsRequests).where(eq(nsRequests.podId, p.id))).toHaveLength(1);
    expect(mailer.sent).toHaveLength(1);
  });

  it('service errors pass through: 400 unresolvable, 404 not mine, 409 second open request', async () => {
    const id = await login();
    const podName = await mkPod(id);
    h.resolves = false;
    const bad = await postNs({ podName, nameservers: NS, reason: REASON });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: "We couldn't find ns1.example.com. Check the spelling." });
    h.resolves = true;
    expect((await postNs({ podName, nameservers: NS, reason: REASON })).status).toBe(201);
    const again = await postNs({ podName, nameservers: NS, reason: REASON });
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: 'This pod already has an open request.' });
    await login();
    expect((await postNs({ podName, nameservers: NS, reason: REASON })).status).toBe(404);
  });

  it.each([
    ['missing fields', { podName: 'x1x' }],
    ['nameservers not an array', { podName: 'x1x', nameservers: 'ns1.example.com', reason: REASON }],
    ['too many nameservers', { podName: 'x1x', nameservers: Array.from({ length: 11 }, (_, i) => `ns${i}.example.com`), reason: REASON }],
  ])('400 on a bad body (%s)', async (_k, body) => {
    await login();
    const r = await postNs(body);
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: 'Some fields are missing or invalid. Check the form and try again.' });
  });

  it('400 on invalid JSON and 413 over 16 KB', async () => {
    await login();
    expect((await NS_POST(req('POST', '/api/ns-requests', { raw: '{nope' }))).status).toBe(400);
    expect((await postNs({ podName: 'x1x', nameservers: NS, reason: 'x'.repeat(17_000) })).status).toBe(413);
  });

  it('PRELAUNCH=1: a non-admin gets 503 (NS opens on launch day) and nothing is asked; an admin gets through', async () => {
    const id = await login();
    const podName = await mkPod(id);
    vi.stubEnv('PRELAUNCH', '1');
    const r = await postNs({ podName, nameservers: NS, reason: REASON });
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ error: 'NS delegation opens on 9 February 2027.' });
    expect(resolves).not.toHaveBeenCalled();
    await ensureAdmin(db, id);
    expect((await postNs({ podName, nameservers: NS, reason: REASON })).status).toBe(201);
  });
});

describe('GET /api/ns-requests', () => {
  it('401 without a session; my requests with no-store', async () => {
    expect((await NS_GET()).status).toBe(401);
    const id = await login();
    const podName = await mkPod(id);
    await postNs({ podName, nameservers: NS, reason: REASON });
    const r = await NS_GET();
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(await r.json()).toEqual({ requests: [expect.objectContaining({ podName, nameservers: NS, status: 'open' })] });
  });
});

describe('POST /api/name-requests', () => {
  it('401 without a session, 403 on CSRF, before reCAPTCHA', async () => {
    expect((await postName(nameBody(two()))).status).toBe(401);
    await login();
    expect((await postName(nameBody(two()), { origin: 'https://evil.example' })).status).toBe(403);
    expect((await postName(nameBody(two()), { ct: null })).status).toBe(403);
    expect(verifyRecaptcha).not.toHaveBeenCalled();
  });

  it('201 {ok:true}: reCAPTCHA v3 checked for action name_request on our host, request stored', async () => {
    await login();
    const name = two();
    const r = await NAME_POST(new Request(ORIGIN + '/api/name-requests', {
      method: 'POST',
      headers: { origin: ORIGIN, 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9' },
      body: JSON.stringify(nameBody(name)),
    }));
    expect(r.status).toBe(201);
    expect(await r.json()).toEqual({ ok: true });
    expect(verifyRecaptcha).toHaveBeenCalledWith('tok', '203.0.113.9', 'localhost', 'name_request');
    expect(await db.select().from(nameRequests).where(eq(nameRequests.name, name))).toHaveLength(1);
  });

  it('a free name: 400 with the service message', async () => {
    await login();
    const r = await postName(nameBody('hello-free-name'));
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: 'That name is free. Claim it now.' });
  });

  it('400 on a failed reCAPTCHA, before the service', async () => {
    await login();
    h.recaptcha = { ok: false, score: 0.1 };
    const name = two();
    const r = await postName(nameBody(name));
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual(HUMAN_FAIL);
    expect(await db.select().from(nameRequests).where(eq(nameRequests.name, name))).toHaveLength(0);
  });

  it('low score: 400 asking for v2 with a challenge token for name_request (not claim)', async () => {
    const id = await login();
    h.recaptcha = { ok: false, score: 0.3, lowScore: true };
    const r = await postName(nameBody(two()));
    expect(r.status).toBe(400);
    const b = (await r.json()) as { error: string; challenge: string; challengeToken: string };
    expect(b).toEqual({ error: "Please confirm you're human.", challenge: 'v2', challengeToken: expect.any(String) });
    expect(verifyChallenge(b.challengeToken, id, 'name_request')).toBe(true);
    expect(verifyChallenge(b.challengeToken, id, 'claim')).toBe(false);
  });

  it('v2 with a valid name_request challenge: v2 verified, v3 skipped, 201', async () => {
    const id = await login();
    const challengeToken = issueChallenge(id, 'name_request');
    const r = await postName(nameBody(two(), { recaptchaToken: undefined, recaptchaV2Token: 'v2tok', challengeToken }));
    expect(r.status).toBe(201);
    expect(verifyRecaptchaV2).toHaveBeenCalledWith('v2tok', null, 'localhost');
    expect(verifyRecaptcha).not.toHaveBeenCalled();
  });

  it('v2 with a claim challenge, or none: 400 and Google is not asked', async () => {
    const id = await login();
    for (const extra of [{ challengeToken: issueChallenge(id, 'claim') }, {}]) {
      const r = await postName(nameBody(two(), { recaptchaToken: undefined, recaptchaV2Token: 'v2tok', ...extra }));
      expect(r.status).toBe(400);
      expect(await r.json()).toEqual(HUMAN_FAIL);
    }
    expect(verifyRecaptchaV2).not.toHaveBeenCalled();
  });

  it.each([
    ['no human token', { recaptchaToken: undefined }],
    ['a target (name and reason only)', { host: 'vercel', target: 'cname.vercel-dns.com' }],
    ['any other field', { txt: [] }],
    ['reason not a string', { reason: 5 }],
    ['name too long', { name: 'x'.repeat(64) }],
  ])('400 on a bad body (%s)', async (_k, extra) => {
    await login();
    const r = await postName(nameBody(two(), extra));
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: 'Some fields are missing or invalid. Check the form and try again.' });
    expect(verifyRecaptcha).not.toHaveBeenCalled();
  });

  it('PRELAUNCH=1: a non-admin gets 503 before reCAPTCHA; an admin gets through', async () => {
    const id = await login();
    vi.stubEnv('PRELAUNCH', '1');
    const r = await postName(nameBody(two()));
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ error: 'Name requests open on 9 February 2027.' });
    expect(verifyRecaptcha).not.toHaveBeenCalled();
    await ensureAdmin(db, id);
    expect((await postName(nameBody(two()))).status).toBe(201);
  });
});

describe('GET /api/name-requests', () => {
  it('401 without a session; my requests with no-store', async () => {
    expect((await NAME_GET()).status).toBe(401);
    await login();
    const name = two();
    expect((await postName(nameBody(name))).status).toBe(201);
    const r = await NAME_GET();
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(await r.json()).toEqual({ requests: [expect.objectContaining({ name, status: 'open' })] });
  });
});
