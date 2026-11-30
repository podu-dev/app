import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { pods, sharedTxt, users } from '@/db/schema';
import type { Db } from '@/db/client';

const h = vi.hoisted(() => ({ session: null as null | { user: { id: number; login: string } }, deps: null as unknown }));
vi.mock('@/auth', () => ({ auth: async () => (await import('../helpers/session')).withSignIn(h.session) }));
vi.mock('@/lib/deps', () => ({ getDeps: () => h.deps }));

import { POST, maxDuration as addMax } from '@/app/api/pods/[name]/shared-txt/route';
import { DELETE, maxDuration as removeMax } from '@/app/api/pods/[name]/shared-txt/[id]/route';

const ORIGIN = 'http://localhost:3000';
const DAY = 86_400_000;
const TOKEN = '4548a860cfcb9bfe65da';
let db: Db;
let dns: FakeDnsProvider;
let uid = 7000;
let seq = 0;

async function loginWithPod(): Promise<{ id: number; name: string }> {
  const id = ++uid;
  const name = `shr${++seq}x`;
  await db.insert(users).values({ id, login: `u${id}`, ghCreatedAt: new Date(Date.now() - 400 * DAY) });
  await db.insert(pods).values({ name, userId: id, host: 'vercel', records: { '@': { CNAME: 'cname.vercel-dns.com' } }, status: 'active' });
  h.session = { user: { id, login: `u${id}` } };
  return { id, name };
}
const post = (name: string, body: unknown, o: { origin?: string; ct?: string; raw?: string } = {}) =>
  POST(
    new Request(`${ORIGIN}/api/pods/${name}/shared-txt`, {
      method: 'POST',
      headers: { origin: o.origin ?? ORIGIN, 'content-type': o.ct ?? 'application/json' },
      body: o.raw ?? JSON.stringify(body),
    }),
    { params: Promise.resolve({ name }) },
  );
const del = (name: string, id: string, origin = ORIGIN) =>
  DELETE(new Request(`${ORIGIN}/api/pods/${name}/shared-txt/${id}`, { method: 'DELETE', headers: { origin } }), { params: Promise.resolve({ name, id }) });

beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(() => {
  dns = new FakeDnsProvider();
  h.deps = { db, dns };
  h.session = null;
  delete process.env.AUTH_URL;
});

describe('POST /api/pods/[name]/shared-txt', () => {
  it('allows DNS time', () => {
    expect(addMax).toBe(60);
    expect(removeMax).toBe(60);
  });
  it('401 without a session, 403 cross-origin or without JSON', async () => {
    expect((await post('x', { preset: 'vercel', value: 'v' })).status).toBe(401);
    const { name } = await loginWithPod();
    expect((await post(name, { preset: 'vercel', value: 'v' }, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await post(name, { preset: 'vercel', value: 'v' }, { ct: 'text/plain' })).status).toBe(403);
  });
  it('400 on a bad body, 413 on a huge one', async () => {
    const { name } = await loginWithPod();
    expect((await post(name, { preset: 'vercel' })).status).toBe(400);
    expect((await post(name, null, { raw: '{' })).status).toBe(400);
    expect((await post(name, { preset: 'vercel', value: 'x'.repeat(5000) })).status).toBe(400);
    expect((await post(name, null, { raw: JSON.stringify({ preset: 'vercel', value: 'x'.repeat(20_000) }) })).status).toBe(413);
  });
  it('201 with the stored value when it is in DNS', async () => {
    const { name } = await loginWithPod();
    const r = await post(name, { preset: 'vercel', value: `vc-domain-verify=${name}.podu.dev,${TOKEN}` });
    expect(r.status).toBe(201);
    expect(await r.json()).toMatchObject({ status: 'active', value: { name: '_vercel.podu.dev', value: `vc-domain-verify=${name}.podu.dev,${TOKEN}` } });
    expect(dns.sharedValues('_vercel')).toContain(`vc-domain-verify=${name}.podu.dev,${TOKEN}`);
  });
  it('202 when DNS follows from the sync', async () => {
    const { name } = await loginWithPod();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    dns.failNext(1);
    const r = await post(name, { preset: 'vercel', value: `vc-domain-verify=${name}.podu.dev,${TOKEN}` });
    expect(r.status).toBe(202);
    expect(await r.json()).toMatchObject({ status: 'pending', message: 'Saved. It will appear in DNS shortly.' });
    vi.restoreAllMocks();
  });
  it('201 for a reserved pod (verification before pointing)', async () => {
    const { name } = await loginWithPod();
    await db.update(pods).set({ status: 'reserved', host: null, records: {}, reservedUntil: new Date(Date.now() + 14 * DAY) }).where(eq(pods.name, name));
    const value = `vc-domain-verify=${name}.podu.dev,${TOKEN}`;
    const r = await post(name, { preset: 'vercel', value });
    expect(r.status).toBe(201);
    expect(dns.sharedValues('_vercel')).toContain(value);
    expect(await db.select().from(sharedTxt).where(eq(sharedTxt.value, value))).toHaveLength(1);
  });
  it("400 for another pod's domain; 404 for someone else's pod", async () => {
    const a = await loginWithPod();
    const b = await loginWithPod();
    const r = await post(b.name, { preset: 'vercel', value: `vc-domain-verify=evil${b.name}.podu.dev,${TOKEN}` });
    expect(r.status).toBe(400);
    expect((await r.json()).error).toContain('another domain');
    expect((await post(a.name, { preset: 'vercel', value: `vc-domain-verify=${a.name}.podu.dev,${TOKEN}` })).status).toBe(404);
  });
});

describe('DELETE /api/pods/[name]/shared-txt/[id]', () => {
  it('removes the owner value; 404 for others and bad ids; 403 cross-origin', async () => {
    const { name, id: owner } = await loginWithPod();
    const added = await (await post(name, { preset: 'vercel', value: `vc-domain-verify=${name}.podu.dev,${TOKEN}` })).json();
    const id = String(added.value.id);
    expect((await del(name, id, 'https://evil.example')).status).toBe(403);
    await loginWithPod();
    expect((await del(name, id)).status).toBe(404);
    h.session = { user: { id: owner, login: `u${owner}` } };
    for (const bad of ['0', 'abc', '-1', '1e3', '99999999999999999999']) expect((await del(name, bad)).status).toBe(404);
    const r = await del(name, id);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true });
    expect(await db.select().from(sharedTxt).where(eq(sharedTxt.id, Number(id)))).toEqual([]);
    expect(dns.sharedValues('_vercel')).not.toContain(`vc-domain-verify=${name}.podu.dev,${TOKEN}`);
  });
  it('401 without a session', async () => {
    expect((await del('x', '1')).status).toBe(401);
  });
});
