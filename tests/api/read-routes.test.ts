import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { createTestDb } from '../helpers/db';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { abuseReports, pods, rateLimits, users } from '@/db/schema';
import { eq } from 'drizzle-orm';
import type { Db } from '@/db/client';

const h = vi.hoisted(() => ({
  session: null as null | { user: { id: number; login: string } },
  deps: null as unknown,
  recaptcha: { ok: true, score: 0.9 },
}));
vi.mock('@/auth', () => ({ auth: async () => (await import('../helpers/session')).withSignIn(h.session) }));
vi.mock('@/lib/deps', () => ({ getDeps: () => h.deps }));
vi.mock('@/lib/security/recaptcha', () => ({ verifyRecaptcha: vi.fn(async () => h.recaptcha) }));

import { GET as LIST } from '@/app/api/pods/route';
import { GET as ONE } from '@/app/api/pods/[name]/route';
import { POST as REPORT } from '@/app/api/reports/route';
import { verifyRecaptcha } from '@/lib/security/recaptcha';

const ORIGIN = 'http://localhost:3000';
let db: Db;
const ctx = (name: string) => ({ params: Promise.resolve({ name }) });
const report = (body: unknown, o: { origin?: string | null; ip?: string } = {}) => {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (o.ip) headers['x-forwarded-for'] = o.ip;
  if (o.origin !== null) headers.origin = o.origin ?? ORIGIN;
  return REPORT(new Request(ORIGIN + '/api/reports', { method: 'POST', headers, body: JSON.stringify(body) }));
};
const good = { podName: 'abc', reason: 'spam', details: 'Sends spam from this pod.', recaptchaToken: 'tok' };

beforeAll(async () => {
  db = await createTestDb();
  h.deps = { db, dns: new FakeDnsProvider() };
  await db.insert(users).values([{ id: 77, login: 'zed', ghCreatedAt: new Date('2020-01-01') }, { id: 78, login: 'mal', ghCreatedAt: new Date('2020-01-01') }]);
  await db.insert(pods).values({ name: 'gone', userId: 78, host: 'vercel', records: { '@': { CNAME: 'evil.example.com' } }, status: 'suspended' });
  await db.insert(pods).values({ name: 'readme', userId: 77, host: 'vercel', records: { '@': { CNAME: 'cname.vercel-dns.com' } }, status: 'active' });
});
beforeEach(() => {
  h.session = null;
  h.recaptcha = { ok: true, score: 0.9 };
  vi.mocked(verifyRecaptcha).mockClear();
  delete process.env.AUTH_URL;
});

describe('GET /api/pods', () => {
  it('401 without a session', async () => {
    const r = await LIST();
    expect(r.status).toBe(401);
  });
  it('200 with my pods, limit and no-store', async () => {
    h.session = { user: { id: 77, login: 'zed' } };
    const r = await LIST();
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    const b = await r.json();
    expect(b.limit).toBe(15);
    expect(b.pods.map((p: { name: string }) => p.name)).toEqual(['readme']);
  });
  it('limit is the personal limit when one is set', async () => {
    await db.insert(users).values({ id: 79, login: 'big', ghCreatedAt: new Date('2020-01-01'), podLimit: 12, podLimitReason: 'maintainer' });
    h.session = { user: { id: 79, login: 'big' } };
    const b = await (await LIST()).json();
    expect(b).toEqual({ pods: [], limit: 12 });
  });
});

describe('GET /api/pods/[name]: owner only (the public view is Look up on www, behind Turnstile)', () => {
  it('401 signed out, before anything is read', async () => {
    const r = await ONE(new Request(ORIGIN + '/api/pods/readme'), ctx('readme'));
    expect(r.status).toBe(401);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(await r.json()).toEqual({ error: 'Sign in first.' });
  });
  it("404 with the same body for someone else's pod (live or taken down) and for no such pod", async () => {
    h.session = { user: { id: 78, login: 'mal' } };
    const none = await ONE(new Request(ORIGIN + '/api/pods/zzz'), ctx('zzz'));
    expect(none.status).toBe(404);
    expect(none.headers.get('cache-control')).toBe('no-store');
    const body = await none.text();
    expect(JSON.parse(body)).toEqual({ error: 'No pod with that name.' });
    const other = await ONE(new Request(ORIGIN + '/api/pods/readme'), ctx('readme'));
    expect(other.status).toBe(404);
    expect(other.headers.get('cache-control')).toBe('no-store');
    expect(await other.text()).toBe(body);
    h.session = { user: { id: 77, login: 'zed' } };
    const gone = await ONE(new Request(ORIGIN + '/api/pods/gone'), ctx('gone'));
    expect(gone.status).toBe(404);
    expect(await gone.text()).toBe(body);
    expect(body).not.toContain('evil.example.com');
  });
  it("200 for the owner's own pod, name case-insensitive, never cached", async () => {
    h.session = { user: { id: 77, login: 'zed' } };
    const r = await ONE(new Request(ORIGIN + '/api/pods/ReadMe'), ctx('ReadMe'));
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect((await r.json()).pod).toMatchObject({ name: 'readme', host: 'vercel', records: { '@': { CNAME: 'cname.vercel-dns.com' } } });
  });
  it("the owner's own taken-down pod: 200 with its state, never the raw last scan", async () => {
    const lastScan = { at: '2026-11-15T03:00:00Z', safe_browsing: true, resolves: true, reaches: false };
    await db.insert(pods).values({ name: 'scangone', userId: 78, host: 'vercel', records: {}, status: 'suspended', lastScan });
    h.session = { user: { id: 78, login: 'mal' } };
    const b = await (await ONE(new Request(ORIGIN + '/api/pods/scangone'), ctx('scangone'))).json();
    expect(b.pod).toMatchObject({ name: 'scangone', status: 'suspended' });
    expect(JSON.stringify(b)).not.toContain('safe_browsing');
  });
});

describe('POST /api/reports', () => {
  it('403 without Origin', async () => {
    expect((await report(good, { origin: null })).status).toBe(403);
  });
  it('400 on a bad body', async () => {
    expect((await report({ podName: 'abc' })).status).toBe(400);
  });
  it('400 on low reCAPTCHA, using the report action', async () => {
    h.recaptcha = { ok: false, score: 0.1 };
    expect((await report(good)).status).toBe(400);
    expect(verifyRecaptcha).toHaveBeenCalledWith('tok', null, 'localhost', 'report');
  });
  it('201 on success without a session', async () => {
    const r = await report({ ...good, podName: 'okpod' });
    expect(r.status).toBe(201);
    expect(await r.json()).toEqual({ ok: true });
  });
  it('6th report from one IP in an hour: 429; failed reCAPTCHA does not count; another IP is fine; IP stored only as a hash', async () => {
    h.recaptcha = { ok: false, score: 0.1 };
    // 4 + 5 + 1 attempts stay within the route's 10 attempts per minute (tests/api/route-limits.test.ts covers that one).
    for (let i = 0; i < 4; i++) expect((await report({ ...good, podName: `ipr-bot${i}` }, { ip: '203.0.113.50' })).status).toBe(400);
    h.recaptcha = { ok: true, score: 0.9 };
    for (let i = 0; i < 5; i++) expect((await report({ ...good, podName: `ipr-${i}` }, { ip: '203.0.113.50' })).status).toBe(201);
    const r = await report({ ...good, podName: 'ipr-5' }, { ip: '203.0.113.50' });
    expect(r.status).toBe(429);
    expect(await r.json()).toEqual({ error: "You've sent several reports in the last hour. Try again later or email abuse@podu.dev." });
    expect(Number(r.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect((await report({ ...good, podName: 'ipr-5' }, { ip: '203.0.113.51' })).status).toBe(201);
    const rows = await db.select().from(rateLimits);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row.key).not.toContain('203.0.113');
  });
  it('reportSchema limits match the service: details over 2000 and email over 254 are refused', async () => {
    expect((await report({ ...good, podName: 'lim1', details: 'x'.repeat(2001) })).status).toBe(400);
    expect((await report({ ...good, podName: 'lim2', reporterEmail: 'a'.repeat(250) + '@b.com' })).status).toBe(400);
    expect((await report({ ...good, podName: 'lim3', details: 'x'.repeat(2000), reporterEmail: 'a'.repeat(248) + '@b.com' }, { ip: '203.0.113.52' })).status).toBe(201);
  });
  it('a NUL in the details is dropped (201, stored without it); a control character in the email is a 400, never a 500', async () => {
    const r = await report({ ...good, podName: 'nulpod', details: 'Spam\u0000 from this pod.' }, { ip: '203.0.113.61' });
    expect(r.status).toBe(201);
    const [row] = await db.select().from(abuseReports).where(eq(abuseReports.podName, 'nulpod'));
    expect(row.details).toBe('Spam from this pod.');
    expect((await report({ ...good, podName: 'nulpod', reporterEmail: 'a\u0000@example.com' }, { ip: '203.0.113.62' })).status).toBe(400);
  });
  it('passes service errors through (400 bad name)', async () => {
    const r = await report({ ...good, podName: 'BAD NAME' });
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: 'Enter the pod name as it appears, like myapp.' });
  });
});
