import { beforeAll, beforeEach, describe, expect, it, vi, afterEach } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { nameRequests, nsRequests, pods } from '@/db/schema';
import { approveNameRequest, approveNsRequest } from '@/lib/admin/requests';
import { resyncPod, restorePod } from '@/lib/admin/pods';
import { runSync } from '@/lib/cron/sync';
import { claimPod, settleFirst, updatePod } from '@/lib/pods/service';
import { DnsError } from '@/lib/dns/types';
import { createTestDb } from '../helpers/db';
import { ADMIN, daysAgo, makeDeps, mkPod, mkUser, nm, podByName } from '../admin/helpers';

// "pod live": mailed once, when a newly claimed pod first becomes active (dns_synced_at was null).
// A claim reserves the pod with no DNS; it first becomes active when its owner points it.
let db: Db;
let deps: ReturnType<typeof makeDeps>;
beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(() => {
  deps = makeDeps(db);
  for (const m of ['error', 'warn', 'info'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const target = { host: 'vercel' as const, target: 'cname.vercel-dns.com' };
const liveMails = (name: string) => deps.mailer.sent.filter((m) => m.subject === `${name}.podu.dev is live`);
const session = (u: { id: number; login: string }) => ({ id: u.id, login: u.login });
/** Claim (reserved, only the "is yours" mail) and point the pod: the pointing's result. */
async function claimAndPoint(u: { id: number; login: string }, name: string) {
  expect(await claimPod(deps, session(u), { name })).toMatchObject({ ok: true, status: 'reserved' });
  return updatePod(deps, session(u), name, target);
}

describe('pod live mail: first pointing', () => {
  it('a claim sends only "is yours"; the first pointing that goes live at once mails the owner once', async () => {
    const u = await mkUser(db);
    const name = nm('live');
    expect(await claimPod(deps, session(u), { name })).toMatchObject({ ok: true, status: 'reserved' });
    expect(deps.mailer.sent.map((m) => m.subject)).toEqual([`${name}.podu.dev is yours`]);
    deps.mailer.sent = [];
    expect(await updatePod(deps, session(u), name, target)).toMatchObject({ ok: true, status: 'active' });
    expect(deps.mailer.sent).toHaveLength(1);
    expect(deps.mailer.sent[0]).toMatchObject({ to: u.email, subject: `${name}.podu.dev is live` });
    expect(deps.mailer.sent[0].text).toContain('\nSupport: support@podu.dev\n');
  });

  it('a reserved pod\'s TXT edit sends nothing and does not use up the first-live mail', async () => {
    const u = await mkUser(db);
    const name = nm('live');
    await claimPod(deps, session(u), { name });
    deps.mailer.sent = [];
    expect(await updatePod(deps, session(u), name, { txt: [{ preset: 'atproto', value: 'did=did:plc:v' }] })).toEqual({ ok: true, status: 'reserved' });
    expect(deps.mailer.sent).toHaveLength(0);
    expect(await updatePod(deps, session(u), name, target)).toMatchObject({ ok: true, status: 'active' });
    expect(liveMails(name)).toHaveLength(1);
  });

  it('a first pointing left pending sends nothing; the sync that settles it sends the mail once; later syncs send nothing', async () => {
    const u = await mkUser(db);
    const name = nm('live');
    await claimPod(deps, session(u), { name });
    deps.mailer.sent = [];
    deps.dns.failNext(1);
    expect(await updatePod(deps, session(u), name, target)).toMatchObject({ ok: true, status: 'pending' });
    expect(deps.mailer.sent).toHaveLength(0);

    const s = await runSync(deps, {});
    expect(s.pending.active).toBeGreaterThanOrEqual(1);
    expect(liveMails(name)).toHaveLength(1);
    expect(liveMails(name)[0].to).toBe(u.email);

    await runSync(deps, {});
    expect(liveMails(name)).toHaveLength(1);
  });

  it('no mail when the owner has no email address', async () => {
    const u = await mkUser(db, { email: null });
    const name = nm('live');
    expect(await claimAndPoint(u, name)).toMatchObject({ ok: true, status: 'active' });
    expect(deps.mailer.sent).toHaveLength(0);
  });

  it('a mail failure never fails the pointing', async () => {
    const u = await mkUser(db);
    deps.mailer.send = async () => {
      throw new Error('boom');
    };
    expect(await claimAndPoint(u, nm('live'))).toMatchObject({ ok: true, status: 'active' });
  });
});

describe('pod live mail: never on edits, re-syncs or restores', () => {
  it('editing a live pod sends nothing', async () => {
    const u = await mkUser(db);
    const name = nm('live');
    await claimAndPoint(u, name);
    deps.mailer.sent = [];
    expect(await updatePod(deps, session(u), name, { host: 'netlify', target: 'site.netlify.app' })).toMatchObject({ ok: true, status: 'active' });
    expect(deps.mailer.sent).toHaveLength(0);
  });

  it('an edit that settles via the sync sends nothing for a pod that was live before', async () => {
    const u = await mkUser(db);
    const name = nm('live');
    await claimAndPoint(u, name);
    deps.mailer.sent = [];
    deps.dns.failNext(1);
    expect(await updatePod(deps, session(u), name, { host: 'netlify', target: 'site.netlify.app' })).toMatchObject({ ok: true, status: 'pending' });
    await runSync(deps, {});
    expect((await podByName(db, name)).status).toBe('active');
    expect(liveMails(name)).toHaveLength(0);
  });

  it('a pending pod that was active before (dns_synced_at set) settles via the sync without a mail', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { status: 'pending', dnsSyncedAt: daysAgo(3) });
    await runSync(deps, {});
    expect((await podByName(db, p.name)).status).toBe('active');
    expect(liveMails(p.name)).toHaveLength(0);
  });

  it('admin re-sync of a never-synced pending pod sends nothing', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { status: 'pending' });
    expect(await resyncPod(deps, ADMIN, p.name)).toMatchObject({ ok: true, status: 'active' });
    expect(liveMails(p.name)).toHaveLength(0);
  });

  it('admin restore of a taken-down pod sends no live mail', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { status: 'suspended', dnsSyncedAt: daysAgo(5) });
    expect(await restorePod(deps, ADMIN, p.name, 'Checked by hand')).toMatchObject({ ok: true, status: 'active' });
    expect(liveMails(p.name)).toHaveLength(0);
  });
});

describe('pod live mail: admin name approval', () => {
  async function mkNameReq(userId: number) {
    const [r] = await db
      .insert(nameRequests)
      .values({ name: nm('nr'), userId, reason: 'My project is called this', createdAt: daysAgo(1) })
      .returning();
    return r;
  }

  it('approval reserves the pod and mails the decision only; the live mail comes with the first pointing', async () => {
    const u = await mkUser(db);
    const req = await mkNameReq(u.id);
    expect(await approveNameRequest(deps, ADMIN, req.id, '')).toMatchObject({ ok: true, status: 'reserved' });
    expect(deps.mailer.sent.map((m) => m.subject)).toEqual([`${req.name}.podu.dev is yours`]);
    expect(await updatePod(deps, session(u), req.name, target)).toMatchObject({ ok: true, status: 'active' });
    expect(liveMails(req.name)).toHaveLength(1);
    expect(liveMails(req.name)[0].to).toBe(u.email);
  });
});

describe('pod live mail: NS approval', () => {
  const mkNs = async (podId: number) =>
    (await db.insert(nsRequests).values({ podId, nameservers: ['ns1.example.com', 'ns2.example.com'], reason: 'I run my own DNS server', createdAt: daysAgo(1) }).returning())[0];

  it("delegating a reserved pod is its first activation: the live mail once, then the decision", async () => {
    const u = await mkUser(db);
    const name = nm('live');
    await claimPod(deps, session(u), { name });
    deps.mailer.sent = [];
    const req = await mkNs((await podByName(db, name)).id);
    expect(await approveNsRequest(deps, ADMIN, req.id, '')).toEqual({ ok: true, status: 'active' });
    expect(deps.mailer.sent.map((m) => m.subject)).toEqual([`${name}.podu.dev is live`, `Nameservers approved for ${name}.podu.dev`]);
    expect(await podByName(db, name)).toMatchObject({ status: 'active', reservedUntil: null, dnsSyncedAt: deps.now!() });
  });

  it('a reserved pod whose delegation is left pending gets the live mail from the sync, once', async () => {
    const u = await mkUser(db);
    const name = nm('live');
    await claimPod(deps, session(u), { name });
    deps.mailer.sent = [];
    const req = await mkNs((await podByName(db, name)).id);
    deps.dns.failNext(1);
    expect(await approveNsRequest(deps, ADMIN, req.id, '')).toEqual({ ok: true, status: 'pending' });
    expect(liveMails(name)).toHaveLength(0);
    await runSync(deps, {});
    await runSync(deps, {});
    expect(liveMails(name)).toHaveLength(1);
  });

  it('delegating a pod that was live before sends only the decision', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { status: 'active', dnsSyncedAt: daysAgo(3) });
    const req = await mkNs(p.id);
    expect(await approveNsRequest(deps, ADMIN, req.id, '')).toEqual({ ok: true, status: 'active' });
    expect(deps.mailer.sent.map((m) => m.subject)).toEqual([`Nameservers approved for ${p.name}.podu.dev`]);
  });
});

describe('pod live mail: exactly once under a double settle', () => {
  it('two settles of the same never-live pod mail once', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { status: 'pending' });
    await Promise.all([runSync(deps, {}), runSync(deps, {})]);
    expect((await db.select().from(pods).where(eq(pods.id, p.id)))[0].status).toBe('active');
    expect(liveMails(p.name)).toHaveLength(1);
  });
});

describe('settleFirst', () => {
  it('only the write that first sets dns_synced_at reports first; a failed apply never does', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { status: 'pending' });
    expect(await settleFirst(deps, p.id, new DnsError('down', true))).toEqual({ status: 'pending', first: false });
    expect((await podByName(db, p.name)).dnsSyncedAt).toBeNull();
    const [a, b] = await Promise.all([settleFirst(deps, p.id, 'ok'), settleFirst(deps, p.id, 'ok')]);
    expect([a.first, b.first].filter(Boolean)).toHaveLength(1);
    expect([a.status, b.status]).toEqual(['active', 'active']);
    expect(await settleFirst(deps, p.id, 'ok')).toEqual({ status: 'active', first: false });
  });

  it('a suspended pod is never settled and never reports first', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { status: 'suspended' });
    expect(await settleFirst(deps, p.id, 'ok')).toEqual({ status: null, first: false });
  });
});
