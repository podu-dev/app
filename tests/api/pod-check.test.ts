import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '../helpers/db';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { pods, rateLimits, users } from '@/db/schema';
import type { Db } from '@/db/client';

const h = vi.hoisted(() => ({
  session: null as null | { user: { id: number; login: string } },
  deps: null as unknown,
  now: new Date('2026-11-23T10:00:00.000Z'),
}));
vi.mock('@/auth', () => ({ auth: async () => (await import('../helpers/session')).withSignIn(h.session) }));
vi.mock('@/lib/deps', () => ({ getDeps: () => h.deps }));

import { POST } from '@/app/api/pods/[name]/check/route';

const ORIGIN = 'http://localhost:3000';
const DAY = 86_400_000;
let db: Db;
let uid = 81_000;
let net: ReturnType<typeof vi.fn>;

async function login(): Promise<{ id: number; login: string }> {
  const id = ++uid;
  const u = { id, login: `pc${id}` };
  await db.insert(users).values({ id, login: u.login, ghCreatedAt: new Date(Date.now() - 400 * DAY) });
  h.session = { user: u };
  return u;
}
let podN = 0;
async function podOf(userId: number, over: Partial<typeof pods.$inferInsert> = {}): Promise<string> {
  const name = `chk${++podN}`;
  await db.insert(pods).values({ name, userId, host: 'vercel', status: 'active', records: { '@': { CNAME: 'x.vercel.app' } }, ...over });
  return name;
}
const post = (name: string, o: { origin?: string | null } = {}) => {
  const headers: Record<string, string> = {};
  if (o.origin !== null) headers.origin = o.origin ?? ORIGIN;
  return POST(new Request(`${ORIGIN}/api/pods/${name}/check`, { method: 'POST', headers }), { params: Promise.resolve({ name }) });
};

beforeAll(async () => {
  db = await createTestDb();
  h.deps = { db, dns: new FakeDnsProvider(), now: () => h.now };
});
beforeEach(() => {
  h.session = null;
  delete process.env.AUTH_URL;
  // DoH says the name resolves; the site answers over HTTPS.
  net = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.startsWith('https://cloudflare-dns.com/')) return new Response(JSON.stringify({ Status: 0, Answer: [{ type: 1 }] }));
    if (url.startsWith('https://')) return new Response(null, { status: 200 });
    throw new TypeError('fetch failed');
  });
  vi.stubGlobal('fetch', net);
});
afterEach(() => vi.unstubAllGlobals());

describe('POST /api/pods/<name>/check (Check now)', () => {
  it('401 signed out; no network call, nothing counted', async () => {
    const r = await post('anything');
    expect(r.status).toBe(401);
    expect(net).not.toHaveBeenCalled();
    expect(await db.select().from(rateLimits)).toHaveLength(0);
  });

  it('403 from another origin or without an Origin header', async () => {
    const u = await login();
    const name = await podOf(u.id);
    expect((await post(name, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await post(name, { origin: null })).status).toBe(403);
    expect(net).not.toHaveBeenCalled();
  });

  it("404 for someone else's pod and for no such pod, with the same body (no probing); no network call", async () => {
    const other = await login();
    const theirs = await podOf(other.id);
    await login();
    const a = await post(theirs);
    const b = await post('no-such-pod-here');
    const c = await post('Not A Name');
    expect([a.status, b.status, c.status]).toEqual([404, 404, 404]);
    expect(await a.json()).toEqual(await b.json());
    expect(net).not.toHaveBeenCalled();
  });

  it('200 {resolves, reaches, https, httpsProblem, at}, no-store; stores nothing on the pod', async () => {
    const u = await login();
    const name = await podOf(u.id);
    const r = await post(name);
    expect(r.status).toBe(200);
    expect(r.headers.get('Cache-Control')).toBe('no-store');
    expect(await r.json()).toEqual({ resolves: true, reaches: true, https: true, httpsProblem: null, at: h.now.toISOString() });
    const [row] = await db.select({ lastScan: pods.lastScan }).from(pods).where((await import('drizzle-orm')).eq(pods.name, name));
    expect(row.lastScan).toBeNull();
  });

  it('a network that fails gives a 200 with false results, not an error', async () => {
    const u = await login();
    const name = await podOf(u.id);
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('fetch failed'))));
    const r = await post(name);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ resolves: false, reaches: false, https: false });
  });

  it('a TLS failure answers with its reason code only: no error message, URL or cause in the body', async () => {
    const u = await login();
    const name = await podOf(u.id);
    const tls = Object.assign(new Error(`Hostname/IP does not match certificate's altnames: Host: ${name}.podu.dev`), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        if (url.startsWith('https://cloudflare-dns.com/')) return new Response(JSON.stringify({ Status: 0, Answer: [{ type: 1 }] }));
        if (url.startsWith('https://')) throw new TypeError('fetch failed', { cause: tls });
        return new Response(null, { status: 301 });
      }),
    );
    const r = await post(name);
    expect(r.status).toBe(200);
    const text = await r.text();
    expect(JSON.parse(text)).toEqual({ resolves: true, reaches: true, https: false, httpsProblem: 'name-mismatch', at: h.now.toISOString() });
    expect(text).not.toMatch(/altnames|fetch failed|podu\.dev/);
  });

  it('409 for a reserved pod (nothing to check yet) and for a taken-down or releasing pod', async () => {
    const u = await login();
    const reserved = await podOf(u.id, { host: null, status: 'reserved', records: {}, reservedUntil: new Date(h.now.getTime() + 5 * DAY) });
    const down = await podOf(u.id, { status: 'suspended' });
    const going = await podOf(u.id, { status: 'deleting' });
    expect(await (await post(reserved)).json()).toEqual({ error: 'Point the pod first, then check it.' });
    expect((await post(reserved)).status).toBe(409);
    expect((await post(down)).status).toBe(409);
    expect((await post(going)).status).toBe(409);
    expect(net).not.toHaveBeenCalled();
  });

  it('6 checks per pod per hour; the 7th is 429 with Retry-After; another pod still works', async () => {
    const u = await login();
    const one = await podOf(u.id);
    const two = await podOf(u.id);
    for (let i = 0; i < 6; i++) expect((await post(one)).status, `check ${i + 1}`).toBe(200);
    const r = await post(one);
    expect(r.status).toBe(429);
    expect(Number(r.headers.get('Retry-After'))).toBeGreaterThan(0);
    expect((await r.json()).error).toMatch(/checked this pod/);
    expect((await post(two)).status).toBe(200);
  });

  it('the per-pod bucket key is a hash of user and pod: no pod name or user id in plain text, one key per pod', async () => {
    const u = await login();
    const one = await podOf(u.id);
    const two = await podOf(u.id);
    const podKeys = async () => new Set((await db.select().from(rateLimits)).filter((r) => r.bucket.startsWith('pod-check-pod')).map((r) => r.key));
    const before = await podKeys();
    expect((await post(one)).status).toBe(200);
    expect((await post(two)).status).toBe(200);
    const keys = new Set([...(await podKeys())].filter((k) => !before.has(k)));
    expect(keys.size).toBe(2);
    for (const k of keys) {
      expect(k).toMatch(/^[0-9a-f]{32}$/);
      expect(k).not.toContain(one);
      expect(k).not.toContain(String(u.id));
    }
  });

  it('30 checks per user per hour across pods and unknown names (probing is bounded too)', async () => {
    await login();
    for (let i = 0; i < 30; i++) expect((await post(`nope${i}`)).status).toBe(404);
    expect((await post('nope-final')).status).toBe(429);
  });
});
