// Edge-case tests for NS and name requests.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { RecordingMailer } from '@/lib/mail/types';
import { nsRequests, pods, users } from '@/db/schema';
import type { Db } from '@/db/client';
import type { Deps, SessionUser } from '@/lib/pods/service';
import { createNsRequest } from '@/lib/requests/ns';
import { createNameRequest } from '@/lib/requests/names';
import { resolves } from '@/lib/net/doh';

const NOW = new Date('2026-11-18T12:00:00Z');
const DAY = 86_400_000;
const REASON = 'Email and sub-names for my project';
let db: Db;
let uid = 71000;
let seq = 0;
const resolveAll = vi.fn<(host: string) => Promise<boolean>>(async () => true);

beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(() => {
  resolveAll.mockClear();
  vi.stubEnv('MAIL_ADMIN_TO', 'admin@podu.dev');
});
afterEach(() => vi.unstubAllEnvs());

const deps = (): Deps => ({ db, dns: new FakeDnsProvider(), now: () => NOW, mailer: new RecordingMailer(), reservedCacheMs: 0 });
async function mkUser(): Promise<SessionUser> {
  const id = ++uid;
  await db.insert(users).values({ id, login: `sv${id}`, ghCreatedAt: new Date(NOW.getTime() - 400 * DAY) });
  return { id, login: `sv${id}` };
}
async function mkPod(u: SessionUser): Promise<string> {
  const name = `svp${++seq}x`;
  await db.insert(pods).values({ name, userId: u.id, host: 'vercel', records: { '@': { CNAME: 'cname.vercel-dns.com' } }, status: 'active' });
  return name;
}

describe('NS requests: input and IDOR probes', () => {
  it.each([
    [['203.0.113.5', 'ns2.example.com']],
    [['NS1.PODU.DEV.', 'ns2.example.com']],
    [['podu.dev', 'ns2.example.com']],
    [['ns1.example.com', ' NS1.Example.com. ']],
    [['ns1.example.com']],
    [['a b.example.com', 'ns2.example.com']],
    [['ns1.example.com', 'ns2.example.com', 'ns3.example.com', 'ns4.example.com', 'ns5.example.com', 'ns6.example.com', 'ns7.example.com']],
  ])('refuses %j with 400 and never asks DoH', async (nameservers) => {
    const u = await mkUser();
    const name = await mkPod(u);
    const r = await createNsRequest(deps(), u, { podName: name, nameservers, reason: REASON }, resolveAll);
    expect(r).toMatchObject({ ok: false, status: 400 });
    expect(resolveAll).not.toHaveBeenCalled();
  });

  it("another user's pod: 404 before any DoH lookup, nothing stored", async () => {
    const owner = await mkUser();
    const other = await mkUser();
    const name = await mkPod(owner);
    const r = await createNsRequest(deps(), other, { podName: name, nameservers: ['ns1.example.com', 'ns2.example.com'], reason: REASON }, resolveAll);
    expect(r).toMatchObject({ ok: false, status: 404 });
    expect(resolveAll).not.toHaveBeenCalled();
    expect(await db.select().from(nsRequests).innerJoin(pods, eq(pods.id, nsRequests.podId)).where(eq(pods.name, name))).toHaveLength(0);
  });

  it('stores canonical nameservers', async () => {
    const u = await mkUser();
    const name = await mkPod(u);
    expect(await createNsRequest(deps(), u, { podName: ` ${name.toUpperCase()} `, nameservers: [' NS1.Example.COM. ', 'ns2.example.com.'], reason: REASON }, resolveAll)).toEqual({ ok: true });
    const [row] = await db.select({ ns: nsRequests.nameservers }).from(nsRequests).innerJoin(pods, eq(pods.id, nsRequests.podId)).where(eq(pods.name, name));
    expect(row.ns).toEqual(['ns1.example.com', 'ns2.example.com']);
    expect(resolveAll.mock.calls.map((c) => c[0])).toEqual(['ns1.example.com', 'ns2.example.com']);
  });
});

describe('DoH: only cloudflare-dns.com, host encoded', () => {
  it('a host with query characters cannot add parameters or change the endpoint', async () => {
    const urls: string[] = [];
    const f = vi.fn(async (u: string | URL | Request) => {
      urls.push(String(u));
      return new Response(JSON.stringify({ Status: 3 }), { status: 200 });
    }) as unknown as typeof fetch;
    await resolves('x.example.com&type=TXT#@evil.test/', f);
    for (const u of urls) {
      const p = new URL(u);
      expect(p.origin).toBe('https://cloudflare-dns.com');
      expect(p.pathname).toBe('/dns-query');
      expect(p.searchParams.getAll('type')).toHaveLength(1);
      expect(p.searchParams.get('name')).toBe('x.example.com&type=TXT#@evil.test/');
    }
  });
});

describe('name requests: probes', () => {
  it('parallel requests for one name by different users: exactly one is stored', async () => {
    const [a, b, c] = [await mkUser(), await mkUser(), await mkUser()];
    const rs = await Promise.all([a, b, c].map((u) => createNameRequest(deps(), u, { name: 'qy', reason: REASON })));
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    expect(rs.filter((r) => !r.ok)).toEqual([
      { ok: false, status: 409, error: 'Someone has already asked for this name.' },
      { ok: false, status: 409, error: 'Someone has already asked for this name.' },
    ]);
  });
});
