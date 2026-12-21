import { describe, it, expect, afterEach, beforeAll, beforeEach, vi } from 'vitest';
import { createTestDb } from '../helpers/db';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { eq } from 'drizzle-orm';
import { auditLog, pods, users } from '@/db/schema';
import type { Db } from '@/db/client';

const h = vi.hoisted(() => ({
  session: null as null | { user: { id: number; login: string } },
  deps: null as unknown,
  recaptcha: { ok: true, score: 0.9 } as { ok: boolean; score: number; lowScore?: true },
  recaptchaV2: { ok: true },
}));
vi.mock('@/auth', () => ({ auth: async () => (await import('../helpers/session')).withSignIn(h.session) }));
vi.mock('@/lib/deps', () => ({ getDeps: () => h.deps }));
vi.mock('@/lib/security/recaptcha', () => ({ verifyRecaptcha: vi.fn(async () => h.recaptcha), verifyRecaptchaV2: vi.fn(async () => h.recaptchaV2) }));

import { POST, maxDuration as claimMax } from '@/app/api/pods/route';
import { PATCH, DELETE, maxDuration as podMax } from '@/app/api/pods/[name]/route';
import { POST as CHECK_POST } from '@/app/api/check/route';
import { verifyRecaptcha, verifyRecaptchaV2 } from '@/lib/security/recaptcha';
import { issueChallenge, verifyChallenge } from '@/lib/security/challenge';
import { targetShape } from '@/lib/api/http';
import { EMAIL_AUTH_NEEDS_MX, TARGET_HOST_IDS, TXT_AT_NEEDS_A, TXT_AT_NEEDS_POINT, TXT_SWITCH, type PodRecords, type TxtEntry } from '@/lib/pods/records';
import { CUSTOM_NAME_HELP, NAME_ONLY_CUSTOM, PODU_NAME, SPF_AT_ONLY, txtRows } from '@/lib/pods/txt-presets';
import { txtBody } from '@/app/(dash)/pods/[name]/_components/pod-patch';

const ORIGIN = 'http://localhost:3000';
const DAY = 86_400_000;
let db: Db;
let uid = 5000;
let seq = 0;
const nm = () => `api${++seq}x`;
/** A PATCH target (pointing). A claim body is the name and the human check only. */
const body = { host: 'vercel', target: 'cname.vercel-dns.com' };

async function login(): Promise<number> {
  const id = ++uid;
  await db.insert(users).values({ id, login: `u${id}`, ghCreatedAt: new Date(Date.now() - 400 * DAY) });
  h.session = { user: { id, login: `u${id}` } };
  return id;
}
const req = (method: string, path: string, o: { body?: unknown; raw?: string; headers?: Record<string, string>; origin?: string | null; ct?: string | null } = {}) => {
  const headers: Record<string, string> = { ...o.headers };
  if (o.origin !== null) headers.origin = o.origin ?? ORIGIN;
  if (o.ct !== null && method !== 'DELETE') headers['content-type'] = o.ct ?? 'application/json';
  const raw = o.raw ?? (o.body === undefined ? undefined : JSON.stringify(o.body));
  return new Request(ORIGIN + path, { method, headers, body: raw });
};
const claim = (name: string, extra: Record<string, unknown> = {}, o = {}) =>
  POST(req('POST', '/api/pods', { body: { name, recaptchaToken: 'tok', ...extra }, ...o }));
const ctx = (name: string) => ({ params: Promise.resolve({ name }) });
const patch = (name: string, b: unknown) => PATCH(req('PATCH', `/api/pods/${name}`, { body: b }), ctx(name));

beforeAll(async () => {
  db = await createTestDb();
  h.deps = { db, dns: new FakeDnsProvider() };
});
beforeEach(() => {
  h.session = null;
  h.recaptcha = { ok: true, score: 0.9 };
  h.recaptchaV2 = { ok: true };
  vi.mocked(verifyRecaptcha).mockClear();
  vi.mocked(verifyRecaptchaV2).mockClear();
  delete process.env.AUTH_URL;
});

describe('POST /api/pods', () => {
  it('401 without a session', async () => {
    const r = await claim(nm());
    expect(r.status).toBe(401);
    expect(await r.json()).toEqual({ error: 'Sign in first.' });
  });
  it('201 on claim with the reserved pod and its clock, no DNS call, and passes the client ip to recaptcha', async () => {
    await login();
    const dns = (h.deps as { dns: FakeDnsProvider }).dns;
    const calls = dns.calls.length;
    const name = nm();
    const before = Date.now();
    const r = await POST(req('POST', '/api/pods', { body: { name, recaptchaToken: 'tok' }, headers: { 'x-forwarded-for': '203.0.113.9, 10.0.0.1' } }));
    expect(r.status).toBe(201);
    const b = (await r.json()) as { status: string; pod: { name: string; reservedUntil: string } };
    expect(b).toMatchObject({ status: 'reserved', pod: { name } });
    const until = new Date(b.pod.reservedUntil).getTime();
    expect(until).toBeGreaterThanOrEqual(before + 14 * DAY);
    expect(until).toBeLessThanOrEqual(Date.now() + 14 * DAY);
    expect(dns.calls.length).toBe(calls);
    expect(verifyRecaptcha).toHaveBeenCalledWith('tok', '203.0.113.9', 'localhost', 'claim');
  });
  it('a claim body with a target or any other field is refused with the generic 400, nothing stored', async () => {
    await login();
    for (const extra of [body, { host: 'vercel' }, { target: 'x.vercel.app' }, { txt: [] }, { description: 'hi' }, { userId: 1 }]) {
      const name = nm();
      const r = await claim(name, extra);
      expect(r.status).toBe(400);
      expect(await r.json()).toEqual({ error: 'Some fields are missing or invalid. Check the form and try again.' });
      expect(await db.select().from(pods).where(eq(pods.name, name))).toHaveLength(0);
    }
  });
  it('the edit body accepts exactly the shared host list', () => {
    expect(targetShape.host.options).toEqual([...TARGET_HOST_IDS]);
  });
  it.each([
    ['railway', 'g05ns7.up.railway.app', [{ preset: 'railway', value: 'railway-verify=abc', label: '_railway-verify' }]],
    ['codeberg', 'codeberg.page', [{ preset: 'codeberg', value: 'https://codeberg.org/alice/pages.git', label: '_git-pages-repository' }]],
    ['hashnode', 'hashnode.network', [{ preset: 'atproto', value: 'did=did:plc:abc', label: '_atproto' }, { preset: 'discord', value: 'dh=abc', label: '_discord' }]],
    ['surge', 'geo.surge.world', []],
    ['gitlab', 'alice.gitlab.io', [{ preset: 'gitlab', value: 'gitlab-pages-verification-code=abc', label: '_gitlab-pages-verification-code' }]],
    ['heroku', 'target-heroku-shows.herokudns.com', []],
  ])('pointing at the %s preset: stores that host and writes the CNAME and TXT records', async (host, target, rows) => {
    await login();
    const name = nm();
    expect((await claim(name)).status).toBe(201);
    const txt = rows.map(({ preset, value }) => ({ preset, value }));
    const r = await patch(name, { host, target, ...(txt.length ? { txt } : {}) });
    expect(r.status).toBe(200);
    const [row] = await db.select().from(pods).where(eq(pods.name, name));
    expect(row.host).toBe(host);
    expect(row.records).toEqual({ '@': { CNAME: target }, ...Object.fromEntries(rows.map((t) => [t.label, { TXT: [t.value] }])) });
    const sets = (h.deps as { dns: FakeDnsProvider }).dns.sets.filter((s) => s.relativeName === name || s.relativeName.endsWith(`.${name}`));
    expect(sets.map((s) => `${s.relativeName} ${s.type} ${s.values.join(' ')}`).sort()).toEqual(
      [`${name} CNAME ${target}`, ...rows.map((t) => `${t.label}.${name} TXT ${t.value}`)].sort(),
    );
  });
  it('400 for a pointing with 6 TXT names, on a new preset and a custom name too', async () => {
    await login();
    const txt = [
      { preset: 'atproto', value: 'did=did:plc:a' },
      { preset: 'discord', value: 'dh=ab' },
      { preset: 'railway', value: 'railway-verify=a' },
      { preset: 'codeberg', value: 'https://codeberg.org/a/b.git' },
      { preset: 'custom', name: '_one', value: 'x' },
      { preset: 'custom', name: '_two', value: 'x' },
    ];
    const name = nm();
    await claim(name);
    const r = await patch(name, { host: 'railway', target: 'g05ns7.up.railway.app', txt });
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: 'A pod can have at most 5 TXT names.' });
  });
  it('PATCH answers 202 while a pointing waits on DNS', async () => {
    await login();
    const name = nm();
    await claim(name);
    (h.deps as { dns: FakeDnsProvider }).dns.failNext(10);
    const r = await patch(name, body);
    (h.deps as { dns: FakeDnsProvider }).dns.failNext(0);
    expect(r.status).toBe(202);
    expect(await r.json()).toMatchObject({ status: 'pending' });
  });
  it('409 on a duplicate', async () => {
    await login();
    const name = nm();
    expect((await claim(name)).status).toBe(201);
    await login();
    const r = await claim(name);
    expect(r.status).toBe(409);
    expect((await r.json()).error).toMatch(/^Taken/);
  });
  it('400 on failed recaptcha, before touching the service', async () => {
    await login();
    h.recaptcha = { ok: false, score: 0.1 };
    const r = await claim(nm());
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: "Please try again — we couldn't confirm you're human." });
  });
  it('v3 failing only on score: 400 with the v2 challenge and a challenge token for this user, before touching the service', async () => {
    vi.stubEnv('AUTH_SECRET', 'test-auth-secret');
    const id = await login();
    h.recaptcha = { ok: false, score: 0.3, lowScore: true };
    const name = nm();
    const r = await claim(name);
    expect(r.status).toBe(400);
    const b = (await r.json()) as { error: string; challenge: string; challengeToken: string };
    expect(b).toEqual({ error: "Please confirm you're human.", challenge: 'v2', challengeToken: expect.any(String) });
    expect(verifyChallenge(b.challengeToken, id, 'claim')).toBe(true);
    expect(verifyChallenge(b.challengeToken, id + 1, 'claim')).toBe(false);
    expect(verifyRecaptchaV2).not.toHaveBeenCalled();
    expect(await db.select().from(pods).where(eq(pods.name, name))).toHaveLength(0);
    vi.unstubAllEnvs();
  });
});

describe('POST /api/pods: v2 tied to a signed challenge', () => {
  const HUMAN_FAIL = { error: "Please try again — we couldn't confirm you're human." };
  beforeEach(() => vi.stubEnv('AUTH_SECRET', 'test-auth-secret'));
  afterEach(() => vi.unstubAllEnvs());

  /** Asks the API for a challenge the way the browser does (v3 low score) and returns its token. */
  async function challengeFor(): Promise<string> {
    h.recaptcha = { ok: false, score: 0.3, lowScore: true };
    const r = await claim(nm());
    h.recaptcha = { ok: true, score: 0.9 };
    return ((await r.json()) as { challengeToken: string }).challengeToken;
  }

  it('valid challenge: the v2 token is verified with v2 on our host, v3 is skipped and the claim proceeds', async () => {
    await login();
    const challengeToken = await challengeFor();
    vi.mocked(verifyRecaptcha).mockClear();
    const name = nm();
    const r = await POST(req('POST', '/api/pods', { body: { name, recaptchaV2Token: 'v2tok', challengeToken }, headers: { 'x-forwarded-for': '203.0.113.9' } }));
    expect(r.status).toBe(201);
    expect(verifyRecaptchaV2).toHaveBeenCalledWith('v2tok', '203.0.113.9', 'localhost');
    expect(verifyRecaptcha).not.toHaveBeenCalled();
    expect(await db.select().from(pods).where(eq(pods.name, name))).toHaveLength(1);
  });
  it('a v2 token without a challenge token: 400 and Google is not called', async () => {
    await login();
    const name = nm();
    const r = await claim(name, { recaptchaToken: undefined, recaptchaV2Token: 'v2tok' });
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual(HUMAN_FAIL);
    expect(verifyRecaptchaV2).not.toHaveBeenCalled();
    expect(verifyRecaptcha).not.toHaveBeenCalled();
    expect(await db.select().from(pods).where(eq(pods.name, name))).toHaveLength(0);
  });
  it('an expired challenge (5 min + 1 s): 400 and Google is not called', async () => {
    const id = await login();
    const challengeToken = issueChallenge(id, 'claim', Date.now() - 5 * 60_000 - 1000);
    const r = await claim(nm(), { recaptchaV2Token: 'v2tok', challengeToken });
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual(HUMAN_FAIL);
    expect(verifyRecaptchaV2).not.toHaveBeenCalled();
  });
  it("a name_request challenge doesn't unlock a claim: 400 and Google is not called", async () => {
    const id = await login();
    const name = nm();
    const r = await claim(name, { recaptchaToken: undefined, recaptchaV2Token: 'v2tok', challengeToken: issueChallenge(id, 'name_request') });
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual(HUMAN_FAIL);
    expect(verifyRecaptchaV2).not.toHaveBeenCalled();
    expect(await db.select().from(pods).where(eq(pods.name, name))).toHaveLength(0);
  });
  it("another user's challenge: 400", async () => {
    await login();
    const theirs = await challengeFor();
    await login();
    const r = await claim(nm(), { recaptchaV2Token: 'v2tok', challengeToken: theirs });
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual(HUMAN_FAIL);
    expect(verifyRecaptchaV2).not.toHaveBeenCalled();
  });
  it('a tampered challenge signature: 400', async () => {
    await login();
    const t = await challengeFor();
    const [p, sig] = t.split('.');
    const r = await claim(nm(), { recaptchaV2Token: 'v2tok', challengeToken: `${p}.${(sig[0] === 'A' ? 'B' : 'A') + sig.slice(1)}` });
    expect(r.status).toBe(400);
    expect(verifyRecaptchaV2).not.toHaveBeenCalled();
  });
  it('a challenge for another action: 400', async () => {
    const id = await login();
    const r = await claim(nm(), { recaptchaV2Token: 'v2tok', challengeToken: issueChallenge(id, 'name_request') });
    expect(r.status).toBe(400);
    expect(verifyRecaptchaV2).not.toHaveBeenCalled();
  });
  it('an over-long challenge token fails validation', async () => {
    await login();
    const r = await claim(nm(), { recaptchaV2Token: 'v2tok', challengeToken: 'x'.repeat(513) });
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: 'Some fields are missing or invalid. Check the form and try again.' });
  });
  it('a valid challenge but a v2 token Google rejects: 400 with the usual message and no new challenge', async () => {
    const id = await login();
    h.recaptchaV2 = { ok: false };
    const name = nm();
    const r = await claim(name, { recaptchaV2Token: 'bad', challengeToken: issueChallenge(id, 'claim') });
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual(HUMAN_FAIL);
    expect(verifyRecaptchaV2).toHaveBeenCalledTimes(1);
    expect(verifyRecaptcha).not.toHaveBeenCalled();
    expect(await db.select().from(pods).where(eq(pods.name, name))).toHaveLength(0);
  });
  it('without AUTH_SECRET a low v3 score is a 500 (no unsigned challenge), and v2 is refused', async () => {
    vi.stubEnv('AUTH_SECRET', '');
    const id = await login();
    h.recaptcha = { ok: false, score: 0.3, lowScore: true };
    expect((await claim(nm())).status).toBe(500);
    vi.stubEnv('AUTH_SECRET', 'test-auth-secret');
    const t = issueChallenge(id, 'claim');
    vi.stubEnv('AUTH_SECRET', '');
    expect((await claim(nm(), { recaptchaV2Token: 'v2tok', challengeToken: t })).status).toBe(400);
    expect(verifyRecaptchaV2).not.toHaveBeenCalled();
  });
});

describe('POST /api/pods (continued)', () => {
  it('400 when neither reCAPTCHA token is sent', async () => {
    await login();
    const r = await POST(req('POST', '/api/pods', { body: { name: nm() } }));
    expect(r.status).toBe(400);
    expect(verifyRecaptcha).not.toHaveBeenCalled();
    expect(verifyRecaptchaV2).not.toHaveBeenCalled();
  });
  it('400 on bad JSON and on zod failure with no internals', async () => {
    await login();
    const a = await POST(req('POST', '/api/pods', { raw: '{nope' }));
    expect(a.status).toBe(400);
    const b = await claim(nm(), { host: 'bogus' });
    expect(b.status).toBe(400);
    const text = JSON.stringify(await b.json());
    expect(text).not.toMatch(/zod|stack|invalid_|path/i);
    const c = await POST(req('POST', '/api/pods', { body: { name: nm() } }));
    expect(c.status).toBe(400);
  });
  it('403 CSRF: wrong or missing Origin, wrong content type', async () => {
    await login();
    for (const o of [{ origin: 'https://evil.example' }, { origin: null }, { ct: 'text/plain' }, { ct: null }]) {
      const r = await claim(nm(), {}, o);
      expect(r.status).toBe(403);
      expect(await r.json()).toEqual({ error: 'Request blocked.' });
    }
    expect(verifyRecaptcha).not.toHaveBeenCalled();
  });
  it('accepts content-type with charset', async () => {
    await login();
    expect((await claim(nm(), {}, { ct: 'application/json; charset=utf-8' })).status).toBe(201);
  });
  it('Origin is checked against AUTH_URL when set', async () => {
    await login();
    process.env.AUTH_URL = 'https://podu.dev';
    expect((await claim(nm())).status).toBe(403);
    expect((await claim(nm(), {}, { origin: 'https://podu.dev' })).status).toBe(201);
  });
  it('reCAPTCHA must have been solved on the AUTH_URL host when set', async () => {
    await login();
    process.env.AUTH_URL = 'https://www.podu.dev';
    expect((await claim(nm(), {}, { origin: 'https://www.podu.dev' })).status).toBe(201);
    expect(verifyRecaptcha).toHaveBeenLastCalledWith('tok', null, 'www.podu.dev', 'claim');
  });
  it('refuses body-supplied userId, id and status on a claim; a PATCH ignores them: the pod belongs to the session user', async () => {
    const me = await login();
    const other = ++uid;
    await db.insert(users).values({ id: other, login: `u${other}`, ghCreatedAt: new Date(Date.now() - 400 * DAY) });
    const name = nm();
    expect((await claim(name, { userId: other, user_id: other, id: 424242, status: 'suspended' })).status).toBe(400);
    expect((await claim(name)).status).toBe(201);
    const [p] = await db.select().from(pods).where(eq(pods.name, name));
    expect(p).toMatchObject({ userId: me, status: 'reserved' });
    const u = await PATCH(req('PATCH', `/api/pods/${name}`, { body: { ...body, userId: other, status: 'suspended', name: 'other' } }), ctx(name));
    expect(u.status).toBe(200);
    expect((await db.select().from(pods).where(eq(pods.name, name)))[0]).toMatchObject({ userId: me, status: 'active' });
  });
  it('413 when content-length or body exceeds 16 KB', async () => {
    await login();
    const big = JSON.stringify({ name: nm(), recaptchaToken: 't', description: 'x'.repeat(17_000) });
    const a = await POST(req('POST', '/api/pods', { raw: big }));
    expect(a.status).toBe(413);
    expect(await a.json()).toEqual({ error: 'Request too large.' });
    const b = await POST(req('POST', '/api/pods', { raw: big, headers: { 'content-length': '10' } }));
    expect(b.status).toBe(413);
    const c = await POST(req('POST', '/api/pods', { raw: '{}', headers: { 'content-length': '99999' } }));
    expect(c.status).toBe(413);
  });
  it('403 for a too-new account (service error passes through)', async () => {
    const id = ++uid;
    await db.insert(users).values({ id, login: `new${id}`, ghCreatedAt: new Date() });
    h.session = { user: { id, login: `new${id}` } };
    const r = await claim(nm());
    expect(r.status).toBe(403);
    expect((await r.json()).error).toMatch(/30 days old/);
  });
});

describe('POST /api/pods early access (PRELAUNCH=1)', () => {
  afterEach(() => vi.unstubAllEnvs());
  it('a non-admin can claim', async () => {
    await login();
    vi.stubEnv('PRELAUNCH', '1');
    const name = nm();
    expect((await claim(name)).status).toBe(201);
    expect(await db.select().from(pods).where(eq(pods.name, name))).toHaveLength(1);
  });
  it('the default limit is 2: the third claim is refused', async () => {
    await login();
    vi.stubEnv('PRELAUNCH', '1');
    expect((await claim(nm())).status).toBe(201);
    expect((await claim(nm())).status).toBe(201);
    const r = await claim(nm());
    expect(r.status).toBe(403);
    expect(await r.json()).toEqual({ error: "You've used all 2 pods. Delete one to claim another." });
  });
  it('a personal limit set in Admin wins over the early-access default', async () => {
    const id = await login();
    vi.stubEnv('PRELAUNCH', '1');
    await db.update(users).set({ podLimit: 3, podLimitReason: 'tester' }).where(eq(users.id, id));
    for (let i = 0; i < 3; i++) expect((await claim(nm())).status).toBe(201);
    expect((await claim(nm())).status).toBe(403);
  });
  it('PRELAUNCH unset: a normal claim works', async () => {
    await login();
    vi.stubEnv('PRELAUNCH', '');
    expect((await claim(nm())).status).toBe(201);
  });
  it('PRELAUNCH=1 still answers 401 without a session and 403 on a CSRF failure first', async () => {
    vi.stubEnv('PRELAUNCH', '1');
    expect((await claim(nm())).status).toBe(401);
    await login();
    expect((await claim(nm(), {}, { origin: 'https://evil.example' })).status).toBe(403);
  });
});

describe('PATCH /api/pods/[name]', () => {
  it('200 for the owner', async () => {
    await login();
    const name = nm();
    await claim(name);
    const r = await PATCH(req('PATCH', `/api/pods/${name}`, { body: { host: 'netlify', target: 'x.netlify.app' } }), ctx(name));
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ status: 'active' });
  });
  it('an old page sending a card id and a new one sending other both work; the stored host comes from the target', async () => {
    await login();
    for (const [host, target, stored] of [['vercel', 'x.netlify.app', 'netlify'], ['other', 'my.example.com', 'other']] as const) {
      const name = nm();
      await claim(name);
      const r = await PATCH(req('PATCH', `/api/pods/${name}`, { body: { host, target } }), ctx(name));
      expect(r.status).toBe(200);
      expect((await db.select().from(pods).where(eq(pods.name, name)))[0].host).toBe(stored);
    }
  });
  it('404 on another user pod', async () => {
    await login();
    const name = nm();
    await claim(name);
    await login();
    const r = await PATCH(req('PATCH', `/api/pods/${name}`, { body }), ctx(name));
    expect(r.status).toBe(404);
  });
  it('the acme preset cannot be steered to another name: a name field, a selector or a wildcard is refused', async () => {
    await login();
    const name = nm();
    await claim(name);
    const value = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJ-_01234';
    for (const entry of [
      { preset: 'acme', value, name: '_acme-challenge.www' },
      { preset: 'acme', value, label: '*' },
      { preset: 'acme', value, selector: 'selector1' },
      { preset: 'acme', value: `*.${value.slice(2)}` },
    ]) {
      const r = await patch(name, { ...body, txt: [entry] });
      expect(r.status, JSON.stringify(entry)).toBe(400);
    }
    const stored = (await db.select().from(pods).where(eq(pods.name, name)))[0].records as Record<string, unknown>;
    expect(stored).toEqual({}); // still the reserved pod's empty records: nothing was written
  });
  it("the acme preset stores _acme-challenge (the name comes from the preset, never the body)", async () => {
    await login();
    const name = nm();
    await claim(name);
    const value = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJ-_01234';
    const r = await patch(name, { ...body, txt: [{ preset: 'acme', value }] });
    expect(r.status).toBe(200);
    expect((await db.select().from(pods).where(eq(pods.name, name)))[0].records).toEqual({ '@': { CNAME: 'cname.vercel-dns.com' }, '_acme-challenge': { TXT: [value] } });
    const bad = await patch(name, { ...body, txt: [{ preset: 'acme', value: 'short' }] });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: 'Paste the TXT value your ACME client shows (43 characters).' });
  });
  it('a reserved pod: a TXT-only body keeps it reserved (200); a pointed pod needs host and target (400); host without target fails the schema', async () => {
    await login();
    const name = nm();
    await claim(name);
    const txtOnly = await patch(name, { txt: [{ preset: 'atproto', value: 'did=did:plc:abc' }] });
    expect(txtOnly.status).toBe(200);
    expect(await txtOnly.json()).toEqual({ status: 'reserved' });
    expect((await db.select().from(pods).where(eq(pods.name, name)))[0]).toMatchObject({ status: 'reserved', records: { _atproto: { TXT: ['did=did:plc:abc'] } } });
    const half = await patch(name, { host: 'vercel' });
    expect(half.status).toBe(400);
    expect(await half.json()).toEqual({ error: 'Some fields are missing or invalid. Check the form and try again.' });
    expect((await patch(name, body)).status).toBe(200);
    const needs = await patch(name, { txt: [] });
    expect(needs.status).toBe(400);
    expect(await needs.json()).toEqual({ error: 'Choose where the pod points.' });
  });
  it('401 without a session, 403 CSRF, 400 bad body', async () => {
    const name = nm();
    expect((await PATCH(req('PATCH', `/api/pods/${name}`, { body }), ctx(name))).status).toBe(401);
    await login();
    expect((await PATCH(req('PATCH', `/api/pods/${name}`, { body, origin: 'https://evil.example' }), ctx(name))).status).toBe(403);
    expect((await PATCH(req('PATCH', `/api/pods/${name}`, { body, ct: 'text/plain' }), ctx(name))).status).toBe(403);
    expect((await PATCH(req('PATCH', `/api/pods/${name}`, { raw: 'x' }), ctx(name))).status).toBe(400);
    expect((await PATCH(req('PATCH', `/api/pods/${name}`, { raw: JSON.stringify({ a: 'x'.repeat(17000) }) }), ctx(name))).status).toBe(413);
  });
});

describe('record policy over HTTP', () => {
  const MX_ON_REQUEST = 'Email (MX) records are added on request. Ask from My Pods.';
  const IPV4_ONLY = 'Podu supports IPv4 only. Use an A record (IPv4) or a CNAME.';
  it('pointing: IPv6 target → 400 with the IPv4-only message', async () => {
    await login();
    const name = nm();
    await claim(name);
    const r = await patch(name, { host: 'server', target: '2606:4700::1111' });
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: IPV4_ONLY });
  });
  it('pointing: two addresses → 200 with the stored records; with mx entries → 400 pointing to the request, nothing stored', async () => {
    await login();
    const name = nm();
    await claim(name);
    const r = await patch(name, { host: 'server', target: '8.8.8.8, 1.1.1.1' });
    expect(r.status).toBe(200);
    expect((await db.select().from(pods).where(eq(pods.name, name)))[0].records).toEqual({ '@': { A: ['8.8.8.8', '1.1.1.1'] } });
    const other = nm();
    await claim(other);
    const refused = await patch(other, { host: 'server', target: '8.8.8.8', mx: [{ priority: 10, host: 'mail.example.com' }] });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: MX_ON_REQUEST });
    expect((await db.select().from(pods).where(eq(pods.name, other)))[0].records).toEqual({});
  });
  it('pointing: malformed mx entries fail the schema with the generic 400', async () => {
    await login();
    const name = nm();
    await claim(name);
    for (const mx of [[{ priority: '10', host: 'mail.example.com' }], [{ host: 'mail.example.com' }], 'mail.example.com', Array.from({ length: 11 }, (_, i) => ({ priority: i, host: `m${i}.example.com` }))]) {
      const r = await patch(name, { host: 'server', target: '8.8.8.8', mx });
      expect(r.status).toBe(400);
      expect(await r.json()).toEqual({ error: 'Some fields are missing or invalid. Check the form and try again.' });
    }
  });
  it('PATCH: mx entries → 400 pointing to the request; omitted mx keeps approved MX; mx [] removes it; IPv6 → 400', async () => {
    const id = await login();
    const name = nm();
    await claim(name);
    const patchIt = (b: unknown) => patch(name, b);
    expect((await patchIt({ host: 'server', target: '8.8.8.8' })).status).toBe(200);
    const refused = await patchIt({ host: 'server', target: '8.8.8.8', mx: [{ priority: 5, host: 'mx.example.com' }] });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: MX_ON_REQUEST });
    const MX = [{ priority: 5, host: 'mx.example.com' }];
    const records = async () => (await db.select().from(pods).where(eq(pods.name, name)))[0].records;
    // Approved MX, as an admin decision writes it.
    await db.update(pods).set({ records: { '@': { A: ['8.8.8.8'], MX } } }).where(eq(pods.name, name));
    expect((await patchIt({ host: 'server', target: '1.1.1.1' })).status).toBe(200);
    expect(await records()).toEqual({ '@': { A: ['1.1.1.1'], MX } });
    expect((await patchIt({ host: 'server', target: '1.1.1.1', mx: [] })).status).toBe(200);
    expect(await records()).toEqual({ '@': { A: ['1.1.1.1'] } });
    const [p] = await db.select().from(pods).where(eq(pods.name, name));
    expect(p.userId).toBe(id);
    const bad = await patchIt({ host: 'server', target: '2606:4700::1111' });
    expect(bad.status).toBe(400);
    expect(await bad.json()).toEqual({ error: IPV4_ONLY });
  });
});

describe('TXT presets over HTTP (never a free name)', () => {
  const GENERIC = { error: 'Some fields are missing or invalid. Check the form and try again.' };
  const stored = async (name: string) => (await db.select().from(pods).where(eq(pods.name, name)))[0].records;

  it('a label or name key is refused with 400 and nothing is stored, on a reserved and on a pointed pod', async () => {
    await login();
    const name = nm();
    await claim(name);
    for (const txt of [[{ label: '_atproto', value: 'did=did:plc:abc' }], [{ name: '_atproto', value: 'did=did:plc:abc' }], [{ preset: 'atproto', label: '_evil', value: 'did=did:plc:abc' }], [{ preset: 'atproto', name: '_evil', value: 'did=did:plc:abc' }]]) {
      for (const b of [{ txt }, { ...body, txt }]) {
        const r = await patch(name, b);
        expect(r.status, JSON.stringify(b)).toBe(400);
      }
    }
    expect(await stored(name)).toEqual({});
    const r = await patch(name, { txt: [{ preset: 'atproto', label: '_evil', value: 'did=did:plc:abc' }] });
    expect(await r.json()).toEqual(GENERIC);
  });

  it('an unknown preset: 400 "Pick what the record is for."', async () => {
    await login();
    const name = nm();
    await claim(name);
    for (const preset of ['Custom', 'github-org', 'vercel', 'ATPROTO', '', 7]) {
      const r = await patch(name, { txt: [{ preset, value: 'x' }] });
      expect(r.status).toBe(400);
      expect(await r.json()).toEqual({ error: 'Pick what the record is for.' });
    }
    const missing = await patch(name, { txt: [{ value: 'x' }] });
    expect(await missing.json()).toEqual({ error: 'Pick what the record is for.' });
  });

  it('a DKIM selector outside the list: 400 with the list, on a TXT key and on a CNAME', async () => {
    await login();
    const name = nm();
    await claim(name);
    await patch(name, { host: 'server', target: '8.8.8.8' });
    await db.update(pods).set({ records: { '@': { A: ['8.8.8.8'], MX: [{ priority: 10, host: 'mx.example.com' }] } } }).where(eq(pods.name, name));
    const LIST = { error: 'Pick the DKIM selector from the list: selector1, selector2, google, s1, s2, k1, resend, zoho, mail.' };
    for (const b of [
      { txt: [{ preset: 'dkim', selector: 'zmail', value: 'p=x' }] },
      { txt: [{ preset: 'dkim', selector: 'S1', value: 'p=x' }] },
      { dkimCname: [{ selector: 'tok1', target: 'tok1.dkim.amazonses.com' }] },
    ]) {
      const r = await patch(name, { host: 'server', target: '8.8.8.8', ...b });
      expect(r.status).toBe(400);
      expect(await r.json()).toEqual(LIST);
    }
    const ok = await patch(name, { host: 'server', target: '8.8.8.8', txt: [{ preset: 'dkim', selector: 's1', value: 'p=x' }], dkimCname: [{ selector: 'selector1', target: 'a.example.com' }] });
    expect(ok.status).toBe(200);
    expect(await stored(name)).toMatchObject({ 's1._domainkey': { TXT: ['p=x'] }, 'selector1._domainkey': { CNAME: 'a.example.com' } });
  });

  it('GitHub Pages is named from the session login, lower case', async () => {
    const id = await login();
    h.session = { user: { id, login: `U${id}` } };
    const name = nm();
    await claim(name);
    expect((await patch(name, { ...body, txt: [{ preset: 'ghpages', value: 'abc123' }] })).status).toBe(200);
    expect(await stored(name)).toEqual({ '@': { CNAME: 'cname.vercel-dns.com' }, [`_github-pages-challenge-u${id}`]: { TXT: ['abc123'] } });
  });

  it('email presets: refused without approved MX, accepted with it', async () => {
    await login();
    const name = nm();
    await claim(name);
    const server = { host: 'server', target: '8.8.8.8' };
    const txt = [{ preset: 'spf', value: 'v=spf1 mx -all' }, { preset: 'dmarc', value: 'v=DMARC1; p=none' }];
    const refused = await patch(name, { ...server, txt });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: EMAIL_AUTH_NEEDS_MX });
    const MX = [{ priority: 10, host: 'mx.example.com' }];
    await db.update(pods).set({ records: { '@': { A: ['8.8.8.8'], MX } } }).where(eq(pods.name, name));
    expect((await patch(name, { ...server, txt })).status).toBe(200);
    expect(await stored(name)).toEqual({ '@': { A: ['8.8.8.8'], MX, TXT: ['v=spf1 mx -all'] }, _dmarc: { TXT: ['v=DMARC1; p=none'] } });
  });

  it('pod-name presets: refused on a CNAME pod and on a reserved pod, accepted on A records', async () => {
    await login();
    const name = nm();
    await claim(name);
    const txt = [{ preset: 'search-console', value: 'google-site-verification=abc' }];
    const reserved = await patch(name, { txt });
    expect(reserved.status).toBe(400);
    expect(await reserved.json()).toEqual({ error: TXT_AT_NEEDS_POINT });
    // Nothing on the pod name yet: pointing at a CNAME host with it says A records are needed.
    const onCname = await patch(name, { ...body, txt });
    expect(onCname.status).toBe(400);
    expect(await onCname.json()).toEqual({ error: TXT_AT_NEEDS_A });
    expect((await patch(name, { host: 'server', target: '8.8.8.8', txt })).status).toBe(200);
    expect(await stored(name)).toEqual({ '@': { A: ['8.8.8.8'], TXT: ['google-site-verification=abc'] } });
  });

  it('a per-preset value error comes back as the 400 message', async () => {
    await login();
    const name = nm();
    await claim(name);
    const r = await patch(name, { txt: [{ preset: 'codeberg', value: 'https://github.com/a/b.git' }] });
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: 'Use the HTTPS clone address of your Codeberg repository, like https://codeberg.org/alice/pages.git.' });
  });
});

describe('custom TXT records over HTTP', () => {
  const row = async (name: string) => (await db.select().from(pods).where(eq(pods.name, name)))[0];
  const audits = async (name: string) =>
    (await db.select().from(auditLog).where(eq(auditLog.podName, name)).orderBy(auditLog.id)).map((a) => ({ action: a.action, before: a.before, after: a.after }));
  const server = { host: 'server', target: '8.8.8.8' };

  it('adding a custom record writes the records, DNS and an audit row; removing it does too', async () => {
    await login();
    const name = nm();
    await claim(name);
    expect((await patch(name, server)).status).toBe(200);
    const txt = [{ preset: 'custom', name: ' _MyService ', value: ' token=1 ' }, { preset: 'custom', name: '@', value: 'my-service=1' }];
    const added = await patch(name, { ...server, txt });
    expect(added.status).toBe(200);
    const records = { '@': { A: ['8.8.8.8'], TXT: ['my-service=1'] }, _myservice: { TXT: ['token=1'] } };
    expect((await row(name)).records).toEqual(records);
    const sets = (h.deps as { dns: FakeDnsProvider }).dns.sets.filter((x) => x.relativeName === name || x.relativeName.endsWith(`.${name}`));
    expect(sets.map((x) => `${x.relativeName} ${x.type} ${x.values.join(' ')}`).sort()).toEqual([`_myservice.${name} TXT token=1`, `${name} A 8.8.8.8`, `${name} TXT my-service=1`]);
    expect((await audits(name)).at(-1)).toEqual({ action: 'update', before: { host: 'server', records: { '@': { A: ['8.8.8.8'] } } }, after: { host: 'server', records } });

    const removed = await patch(name, { ...server, txt: [{ preset: 'custom', name: '@', value: 'my-service=1' }] });
    expect(removed.status).toBe(200);
    expect((await row(name)).records).toEqual({ '@': { A: ['8.8.8.8'], TXT: ['my-service=1'] } });
    expect((await audits(name)).at(-1)).toEqual({ action: 'update', before: { host: 'server', records }, after: { host: 'server', records: { '@': { A: ['8.8.8.8'], TXT: ['my-service=1'] } } } });
  });

  it('a custom @ on a pod already on a CNAME host: the API gives the form\'s TXT_AT_NEEDS_A; moving an A pod with TXT on its name still gives TXT_SWITCH', async () => {
    const id = await login();
    const name = nm();
    await claim(name);
    expect((await patch(name, body)).status).toBe(200);
    const records = (await row(name)).records as PodRecords;
    const txt: TxtEntry[] = [{ preset: 'custom', name: '@', value: 'my-service=1' }];
    const r = await patch(name, { ...body, txt });
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: TXT_AT_NEEDS_A });
    expect(txtBody({ name, host: 'vercel', status: 'active', records, txt: txtRows(records, `u${id}`) }, `u${id}`, txt)).toEqual({ ok: false, error: TXT_AT_NEEDS_A });
    expect((await row(name)).records).toEqual(records);

    expect((await patch(name, { ...server, txt })).status).toBe(200);
    const move = await patch(name, { ...body, txt });
    expect(move.status).toBe(400);
    expect(await move.json()).toEqual({ error: TXT_SWITCH });
  });

  it('a reserved pod: a custom _x name is stored and audited; a custom @ is refused', async () => {
    await login();
    const name = nm();
    await claim(name);
    const ok = await patch(name, { txt: [{ preset: 'custom', name: '_myservice', value: 'token=1' }] });
    expect(ok.status).toBe(200);
    expect(await row(name)).toMatchObject({ status: 'reserved', records: { _myservice: { TXT: ['token=1'] } } });
    expect((await audits(name)).at(-1)).toEqual({ action: 'update', before: { records: {} }, after: { records: { _myservice: { TXT: ['token=1'] } } } });
    const at = await patch(name, { txt: [{ preset: 'custom', name: '@', value: 'x' }] });
    expect(at.status).toBe(400);
    expect(await at.json()).toEqual({ error: TXT_AT_NEEDS_POINT });
  });

  it('the API and the form (txtBody) give the same error, and nothing is stored', async () => {
    const id = await login();
    const name = nm();
    await claim(name);
    expect((await patch(name, server)).status).toBe(200);
    const records = (await row(name)).records as PodRecords;
    const form = (txt: TxtEntry[]) => txtBody({ name, host: 'server', status: 'active', records, txt: txtRows(records, `u${id}`) }, `u${id}`, txt);
    const cases: [TxtEntry[], string][] = [
      [[{ preset: 'custom', name: 'myservice', value: 'x' }], CUSTOM_NAME_HELP],
      [[{ preset: 'custom', name: '_a.b', value: 'x' }], CUSTOM_NAME_HELP],
      [[{ preset: 'custom', value: 'x' }], CUSTOM_NAME_HELP],
      [[{ preset: 'custom', name: '_psl', value: 'x' }], PODU_NAME],
      [[{ preset: 'custom', name: '_vercel', value: 'x' }], PODU_NAME],
      [[{ preset: 'custom', name: '_mta-sts', value: 'v=STSv1; id=1' }], EMAIL_AUTH_NEEDS_MX],
      [[{ preset: 'custom', name: '_x', value: 'v=spf1 -all' }], EMAIL_AUTH_NEEDS_MX],
      [[{ preset: 'custom', name: '@', value: 'v=DMARC1; p=none' }], EMAIL_AUTH_NEEDS_MX],
      [[{ preset: 'atproto', name: '_atproto', value: 'did=did:plc:abc' }], NAME_ONLY_CUSTOM],
    ];
    for (const [txt, error] of cases) {
      const r = await patch(name, { ...server, txt });
      expect(r.status, JSON.stringify(txt)).toBe(400);
      expect(await r.json(), JSON.stringify(txt)).toEqual({ error });
      expect(form(txt), JSON.stringify(txt)).toEqual({ ok: false, error });
    }
    // With approved MX: SPF belongs on the pod name, in the API and in the form alike.
    const MX = [{ priority: 10, host: 'mx.example.com' }];
    const withMx = { '@': { A: ['8.8.8.8'], MX } };
    await db.update(pods).set({ records: withMx }).where(eq(pods.name, name));
    const spf: TxtEntry[] = [{ preset: 'custom', name: '_x', value: 'v=spf1 -all' }];
    const r = await patch(name, { ...server, txt: spf });
    expect(await r.json()).toEqual({ error: SPF_AT_ONLY });
    expect(txtBody({ name, host: 'server', status: 'active', records: withMx, txt: [] }, `u${id}`, spf)).toEqual({ ok: false, error: SPF_AT_ONLY });
    expect((await row(name)).records).toEqual(withMx);
  });

  it('the schema: a name is a string within a loose bound; an unknown key is still refused', async () => {
    await login();
    const name = nm();
    await claim(name);
    const GENERIC = { error: 'Some fields are missing or invalid. Check the form and try again.' };
    for (const entry of [
      { preset: 'custom', name: 5, value: 'x' },
      { preset: 'custom', name: `_${'a'.repeat(100)}`, value: 'x' },
      { preset: 'custom', name: '_x', label: '_y', value: 'x' },
      { preset: 'custom', name: '_x', value: 'x', extra: true },
    ]) {
      const r = await patch(name, { txt: [entry] });
      expect(r.status, JSON.stringify(entry)).toBe(400);
      expect(await r.json(), JSON.stringify(entry)).toEqual(GENERIC);
    }
    const long = await patch(name, { txt: [{ preset: 'custom', name: `_${'a'.repeat(63)}`, value: 'x' }] });
    expect(await long.json()).toEqual({ error: CUSTOM_NAME_HELP });
    expect((await row(name)).records).toEqual({});
  });
});

describe('DELETE /api/pods/[name]', () => {
  it('200 for the owner, 404 afterwards', async () => {
    await login();
    const name = nm();
    await claim(name);
    const r = await DELETE(req('DELETE', `/api/pods/${name}`), ctx(name));
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true });
    expect((await DELETE(req('DELETE', `/api/pods/${name}`), ctx(name))).status).toBe(404);
  });
  it('202 {ok, status: deleting} when the DNS removal is left to the cron', async () => {
    await login();
    const name = nm();
    await claim(name);
    expect((await patch(name, body)).status).toBe(200); // pointed: it has DNS records to remove
    (h.deps as { dns: FakeDnsProvider }).dns.failNext(1);
    const r = await DELETE(req('DELETE', `/api/pods/${name}`), ctx(name));
    expect(r.status).toBe(202);
    expect(await r.json()).toEqual({ ok: true, status: 'deleting' });
  });
  it('401 without session; 403 on foreign Origin; no content-type needed', async () => {
    const name = nm();
    expect((await DELETE(req('DELETE', `/api/pods/${name}`), ctx(name))).status).toBe(401);
    await login();
    expect((await DELETE(req('DELETE', `/api/pods/${name}`, { origin: 'https://evil.example' }), ctx(name))).status).toBe(403);
    expect((await DELETE(req('DELETE', `/api/pods/${name}`, { origin: null }), ctx(name))).status).toBe(403);
  });
});

describe('POST /api/check (www, Turnstile off here)', () => {
  beforeEach(() => {
    vi.stubEnv('TURNSTILE_SECRET', '');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });
  const CHECK = (body: unknown) =>
    CHECK_POST(
      new Request(`${ORIGIN}/api/check`, {
        method: 'POST',
        headers: { origin: 'https://www.podu.dev', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
  it('reports taken after a claim, free otherwise, no auth, no-store', async () => {
    await login();
    const name = nm();
    await claim(name);
    h.session = null;
    const a = await CHECK({ name });
    expect(a.status).toBe(200);
    expect(a.headers.get('cache-control')).toBe('no-store');
    expect(await a.json()).toMatchObject({ status: 'taken' });
    const b = await CHECK({ name: nm() });
    expect(await b.json()).toEqual({ status: 'free' });
  });
  it('passes request-only and blocked names through', async () => {
    const a = await CHECK({ name: 'ai' });
    expect(await a.json()).toEqual({ status: 'request', message: 'Two-letter names are available on request. Ask for it on the claim page.' });
    const b = await CHECK({ name: 'g00gle' });
    expect(await b.json()).toMatchObject({ status: 'reserved' });
  });
  it('invalid / empty name', async () => {
    const a = await CHECK({ name: 'a' });
    expect(await a.json()).toMatchObject({ status: 'invalid' });
    const b = await CHECK({ name: '' });
    expect(await b.json()).toMatchObject({ status: 'invalid' });
    expect(b.headers.get('cache-control')).toBe('no-store');
  });
});

describe('route config', () => {
  it('pod routes allow up to 60 s (DNS writes plus retries)', () => {
    expect([claimMax, podMax]).toEqual([60, 60]);
  });
});
