import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import type { Db } from '@/db/client';
import { nsRequests, pods } from '@/db/schema';
import { restorePod, resyncPod } from '@/lib/admin/pods';
import { approveNsRequest } from '@/lib/admin/requests';
import { ADMIN, CNAME, auditActions, daysAgo, makeDeps, mkLivePod, mkPod, mkUser, podByName } from './helpers';

// a permanent (non-retryable) DNS refusal on an admin approve or restore must not leave
// the pod half-changed and the request marked approved.

let db: Db;
let deps: ReturnType<typeof makeDeps>;
beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(() => {
  deps = makeDeps(db);
});

const nsReq = async (id: number) => (await db.select().from(nsRequests).where(eq(nsRequests.id, id)))[0];

describe('approveNsRequest: permanent DNS refusal', () => {
  it('restores the old host and records (pending), reopens the request, audits ns_approve_failed, 409, no mail', async () => {
    const u = await mkUser(db);
    const p = await mkLivePod(deps, u.id);
    const [req] = await db.insert(nsRequests).values({ podId: p.id, nameservers: ['ns1.example.com', 'ns2.example.com'], reason: 'I run my own DNS', createdAt: daysAgo(1) }).returning();
    deps.dns.failAfterWrites(0, false);

    const r = await approveNsRequest(deps, ADMIN, req.id, 'Fine by me');
    expect(r).toEqual({ ok: false, status: 409, error: expect.stringMatching(/^The DNS provider refused these nameservers: /) });
    expect((r as { error: string }).error).not.toContain('Simulated');

    const row = await podByName(db, p.name);
    expect(row).toMatchObject({ host: 'vercel', records: CNAME, status: 'pending' });
    expect(row.dnsError).not.toMatch(/^permanent:/); // the sync must re-apply the old records
    expect(await nsReq(req.id)).toMatchObject({ status: 'open', decidedBy: null, decidedAt: null, decisionNote: null });
    const [a] = (await auditActions(db, 'ns_approve_failed')).filter((x) => x.podName === p.name);
    expect(a).toMatchObject({ actor: '@boss', userId: ADMIN.id });
    expect(a.after).toMatchObject({ request: req.id, error: 'Simulated partial DNS failure' });
    expect(deps.mailer.sent).toHaveLength(0);
  });

  it('a retryable failure still approves (pending, request approved, mail sent)', async () => {
    const u = await mkUser(db);
    const p = await mkLivePod(deps, u.id);
    const [req] = await db.insert(nsRequests).values({ podId: p.id, nameservers: ['ns1.example.com', 'ns2.example.com'], reason: 'I run my own DNS', createdAt: daysAgo(1) }).returning();
    deps.dns.failNext(1);
    expect(await approveNsRequest(deps, ADMIN, req.id, '')).toEqual({ ok: true, status: 'pending' });
    expect((await nsReq(req.id)).status).toBe('approved');
    expect(deps.mailer.sent).toHaveLength(1);
  });
});

// A name approval makes no DNS call any more (the pod is reserved), so it has no DNS refusal to undo.

describe('reserved pods: NS approval and restore', () => {
  const RESERVED = { host: null, records: {}, status: 'reserved', reservedUntil: new Date('2027-03-10T12:00:00Z') };

  it('an NS approval on a reserved pod delegates it and stops the clock', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, RESERVED);
    const [req] = await db.insert(nsRequests).values({ podId: p.id, nameservers: ['ns1.example.com', 'ns2.example.com'], reason: 'I run my own DNS', createdAt: daysAgo(1) }).returning();
    expect(await approveNsRequest(deps, ADMIN, req.id, '')).toEqual({ ok: true, status: 'active' });
    expect(await podByName(db, p.name)).toMatchObject({ host: 'ns', status: 'active', reservedUntil: null, pointedAt: new Date('2027-03-01T12:00:00Z') });
  });

  it('a refused NS approval puts a reserved pod back to reserved with its clock', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { ...RESERVED, reminder7At: daysAgo(1) });
    const [req] = await db.insert(nsRequests).values({ podId: p.id, nameservers: ['ns1.example.com', 'ns2.example.com'], reason: 'I run my own DNS', createdAt: daysAgo(1) }).returning();
    deps.dns.failAfterWrites(0, false);
    expect(await approveNsRequest(deps, ADMIN, req.id, '')).toMatchObject({ ok: false, status: 409 });
    expect(await podByName(db, p.name)).toMatchObject({ host: null, records: {}, status: 'reserved', reservedUntil: RESERVED.reservedUntil, reminder7At: daysAgo(1), pointedAt: null });
    expect(await nsReq(req.id)).toMatchObject({ status: 'open' });
  });

  it('restoring a pod taken down while reserved makes it reserved again with a fresh 14-day clock; no DNS call without records', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { ...RESERVED, status: 'suspended', reminder7At: daysAgo(2), reminder1At: daysAgo(1) });
    expect(await restorePod(deps, ADMIN, p.name, 'Checked by hand')).toEqual({ ok: true, status: 'reserved' });
    const fresh = new Date('2027-03-15T12:00:00Z');
    expect(await podByName(db, p.name)).toMatchObject({ status: 'reserved', host: null, reservedUntil: fresh, reminder7At: null, reminder1At: null });
    const [a] = (await auditActions(db, 'restore')).filter((x) => x.podName === p.name);
    expect(a.after).toEqual({ status: 'reserved', note: 'Checked by hand', reservedUntil: fresh.toISOString() });
    expect(deps.dns.calls).toEqual([]);
  });

  it('restoring a pointed pod leaves its (empty) clock alone', async () => {
    const u = await mkUser(db);
    const p = await mkLivePod(deps, u.id, { status: 'suspended' });
    expect(await restorePod(deps, ADMIN, p.name, 'Checked by hand')).toEqual({ ok: true, status: 'active' });
    expect(await podByName(db, p.name)).toMatchObject({ reservedUntil: null, reminder7At: null, reminder1At: null });
  });

  it('Re-sync retries a reserved pod with a permanent dns_error, keeps it reserved and never sets dns_synced_at', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { ...RESERVED, records: { _x: { TXT: ['v'] } }, dnsError: 'permanent: refused' });
    expect(await resyncPod(deps, ADMIN, p.name)).toEqual({ ok: true, status: 'reserved', dnsError: null });
    expect(deps.dns.sets).toEqual([{ relativeName: `_x.${p.name}`, type: 'TXT', values: ['v'], podId: p.id }]);
    expect(await podByName(db, p.name)).toMatchObject({ status: 'reserved', dnsError: null, dnsSyncedAt: null, reservedUntil: RESERVED.reservedUntil });
    // A permanent refusal again stays permanent (the sync does not loop on it); a retryable one is left for the sync.
    deps.dns.failAfterWrites(0, false);
    expect(await resyncPod(deps, ADMIN, p.name)).toMatchObject({ ok: true, status: 'reserved' });
    expect((await podByName(db, p.name)).dnsError).toBe('permanent: Simulated partial DNS failure');
    deps.dns.failNext(1);
    await resyncPod(deps, ADMIN, p.name);
    expect((await podByName(db, p.name)).dnsError).toBe('Simulated DNS failure');
  });

  it('restoring a reserved pod with TXT writes the TXT back', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { ...RESERVED, status: 'suspended', records: { _x: { TXT: ['v'] } } });
    expect(await restorePod(deps, ADMIN, p.name, 'Checked by hand')).toEqual({ ok: true, status: 'reserved' });
    expect(deps.dns.sets).toEqual([{ relativeName: `_x.${p.name}`, type: 'TXT', values: ['v'], podId: p.id }]);
    expect(await podByName(db, p.name)).toMatchObject({ status: 'reserved', dnsError: null });
  });
});

describe('restorePod: permanent DNS refusal', () => {
  it('keeps the pod suspended, drops DNS, audits restore_failed, 409', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { status: 'suspended' });
    deps.dns.failAfterWrites(1, false);
    const r = await restorePod(deps, ADMIN, p.name, 'Checked by hand');
    expect(r).toEqual({ ok: false, status: 409, error: expect.stringMatching(/^The DNS provider refused/) });
    expect((await podByName(db, p.name)).status).toBe('suspended');
    expect(deps.dns.sets.filter((s) => s.podId === p.id)).toEqual([]);
    const [a] = (await auditActions(db, 'restore_failed')).filter((x) => x.podName === p.name);
    expect(a).toMatchObject({ actor: '@boss' });
    expect(a.after).toMatchObject({ status: 'suspended', error: 'Simulated partial DNS failure' });
  });

  it('a retryable failure still restores (pending)', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { status: 'suspended' });
    deps.dns.failNext(1);
    expect(await restorePod(deps, ADMIN, p.name, 'Checked by hand')).toEqual({ ok: true, status: 'pending' });
    expect((await db.select().from(pods).where(eq(pods.id, p.id)))[0].status).toBe('pending');
  });
});

describe('resyncPod: retries a permanently refused pending pod on demand', () => {
  it('a pending pod marked permanent goes active on Re-sync', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { status: 'pending', dnsError: 'permanent: Name is held by another pod' });
    expect(await resyncPod(deps, ADMIN, p.name)).toEqual({ ok: true, status: 'active', dnsError: null });
    expect(await podByName(db, p.name)).toMatchObject({ status: 'active', dnsError: null });
  });
});

describe('undo after a refused NS write races an owner edit', () => {
  it("an owner edit that lands during the refused NS write keeps its DNS records (undo must not wipe them)", async () => {
    const { updatePod } = await import('@/lib/pods/service');
    const u = await mkUser(db);
    const p = await mkLivePod(deps, u.id);
    const [req] = await db.insert(nsRequests).values({ podId: p.id, nameservers: ['ns1.example.com', 'ns2.example.com'], reason: 'I run my own DNS', createdAt: daysAgo(1) }).returning();
    const fake = deps.dns;
    const real = fake.applyPod.bind(fake);
    let raced = false;
    fake.applyPod = async (podId, podName, sets) => {
      if (!raced && sets.some((s) => s.type === 'NS')) {
        raced = true;
        // The owner moves the pod to Netlify while the admin's NS write is in flight; then the provider refuses the NS.
        const r = await updatePod({ ...deps, dns: { ...fake, applyPod: real, deletePod: fake.deletePod.bind(fake), listManaged: fake.listManaged.bind(fake) } }, { id: u.id, login: u.login }, p.name, { host: 'netlify', target: 'x.netlify.app' });
        expect(r).toEqual({ ok: true, status: 'active' });
        throw new (await import('@/lib/dns/types')).DnsError('refused', false);
      }
      return real(podId, podName, sets);
    };
    expect(await approveNsRequest(deps, ADMIN, req.id, '')).toMatchObject({ ok: false, status: 409 });
    const row = await podByName(db, p.name);
    expect(row).toMatchObject({ host: 'netlify', status: 'active' });
    // The pod says active on Netlify, so its CNAME must still be in DNS.
    expect(fake.sets.filter((s) => s.podId === p.id)).toEqual([expect.objectContaining({ type: 'CNAME', values: ['x.netlify.app'] })]);
  });
});

describe('restore refusal races an owner edit', () => {
  it('an owner edit that completes during the refused restore write is not left active without DNS records', async () => {
    const { updatePod } = await import('@/lib/pods/service');
    const { DnsError } = await import('@/lib/dns/types');
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { status: 'suspended' });
    const fake = deps.dns;
    const real = fake.applyPod.bind(fake);
    let raced = false;
    fake.applyPod = async (podId, podName, sets) => {
      if (!raced) {
        raced = true;
        const ownerDeps = { ...deps, dns: { applyPod: real, deletePod: fake.deletePod.bind(fake), listManaged: fake.listManaged.bind(fake), applyShared: fake.applyShared.bind(fake) } };
        expect(await updatePod(ownerDeps, { id: u.id, login: u.login }, p.name, { host: 'netlify', target: 'x.netlify.app' })).toEqual({ ok: true, status: 'active' });
        throw new DnsError('refused', false);
      }
      return real(podId, podName, sets);
    };
    await restorePod(deps, ADMIN, p.name, 'Checked by hand');
    const row = await podByName(db, p.name);
    const live = fake.sets.filter((s) => s.podId === p.id);
    // Either the pod is back to suspended with no DNS, or it is active with its records: never active with nothing.
    if (row.status === 'suspended') expect(live).toEqual([]);
    else expect(live).toEqual([expect.objectContaining({ type: 'CNAME', values: ['x.netlify.app'] })]);
  });
});
