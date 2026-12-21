import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import type { Db } from '@/db/client';
import { nameRequests, nsRequests, pods, reservedNames } from '@/db/schema';
import { approveNameRequest, approveNsRequest, listNsRequests, NS_LOOKUP_CAP } from '@/lib/admin/requests';
import { takedown } from '@/lib/admin/moderation';
import { ADMIN, CNAME, daysAgo, makeDeps, mkLivePod, mkPod, mkUser, nm } from './helpers';

// Admin requests: name approval re-runs the name policy; the NS page's DoH lookups are deduplicated and capped;
// concurrent decisions on one request give exactly one success.
let db: Db;
let deps: ReturnType<typeof makeDeps>;
beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(() => {
  deps = makeDeps(db);
});

const mkNameReq = async (userId: number, name = nm('nr')) =>
  (await db.insert(nameRequests).values({ name, userId, reason: 'My project is called this', host: 'vercel', records: CNAME, createdAt: daysAgo(1) }).returning())[0];
const mkNs = async (podId: number, nameservers: string[]) =>
  (await db.insert(nsRequests).values({ podId, nameservers, reason: 'I run my own DNS', createdAt: daysAgo(1) }).returning())[0];

describe('name approve re-runs the name policy (except request-only)', () => {
  it('refuses a name the owner reserved after the request (409, nothing created, request stays open)', async () => {
    const u = await mkUser(db);
    const req = await mkNameReq(u.id);
    await db.insert(reservedNames).values({ name: req.name, action: 'add', reason: 'brand', match: 'exact' });
    const r = await approveNameRequest(deps, ADMIN, req.id, '');
    expect(r).toMatchObject({ ok: false, status: 409 });
    expect(await db.select().from(pods).where(eq(pods.name, req.name))).toEqual([]);
    expect((await db.select().from(nameRequests).where(eq(nameRequests.id, req.id)))[0].status).toBe('open');
    expect(deps.dns.calls).toEqual([]);
  });

  it('refuses a technical name and an offensive one; still approves a request-only (two-letter) name', async () => {
    const u = await mkUser(db, { podLimit: 10, podLimitReason: 'test' });
    for (const name of ['autodiscover', 'shit']) {
      const req = await mkNameReq(u.id, name);
      expect(await approveNameRequest(deps, ADMIN, req.id, '')).toMatchObject({ ok: false, status: 409 });
      await db.delete(nameRequests).where(eq(nameRequests.id, req.id));
    }
    const two = await mkNameReq(u.id, 'qz');
    expect(await approveNameRequest(deps, ADMIN, two.id, '')).toMatchObject({ ok: true, status: 'reserved' });
  });
});

describe('NS page lookups', () => {
  it('each distinct nameserver is looked up once, and at most NS_LOOKUP_CAP per render (the rest read as not checked)', async () => {
    const hosts = Array.from({ length: 6 }, (_, i) => `ns${i}.shared.example.com`);
    for (let i = 0; i < 20; i++) {
      const u = await mkUser(db);
      const p = await mkPod(db, u.id);
      await mkNs(p.id, [...hosts.slice(0, 2), `own${i}a.example.net`, `own${i}b.example.net`]);
    }
    const seen: string[] = [];
    const list = await listNsRequests(deps, async (h) => {
      seen.push(h);
      return true;
    });
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.length).toBeLessThanOrEqual(NS_LOOKUP_CAP);
    const shared = list.flatMap((r) => r.nameservers).filter((n) => n.host === hosts[0]);
    expect(shared.every((n) => n.resolves === true)).toBe(true);
  });
});

describe('concurrent decisions', () => {
  it('two approvals of one name request, of one NS request, two takedowns of one pod: exactly one succeeds each time', async () => {
    const u = await mkUser(db);
    const req = await mkNameReq(u.id);
    const a = await Promise.all([approveNameRequest(deps, ADMIN, req.id, ''), approveNameRequest(deps, ADMIN, req.id, '')]);
    expect(a.filter((x) => x.ok)).toHaveLength(1);
    expect(await db.select().from(pods).where(eq(pods.name, req.name))).toHaveLength(1);

    const p = await mkLivePod(deps, u.id);
    const ns = await mkNs(p.id, ['ns1.example.com', 'ns2.example.com']);
    const b = await Promise.all([approveNsRequest(deps, ADMIN, ns.id, ''), approveNsRequest(deps, ADMIN, ns.id, '')]);
    expect(b.filter((x) => x.ok)).toHaveLength(1);

    const t = await Promise.all([takedown(deps, ADMIN, { podName: p.name, note: 'Phishing', ban: false }), takedown(deps, ADMIN, { podName: p.name, note: 'Phishing', ban: true })]);
    expect(t.filter((x) => x.ok)).toHaveLength(1);
  });
});
