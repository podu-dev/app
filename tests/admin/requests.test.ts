import { maskLogin } from '@/lib/pods/mask-login';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import type { Db } from '@/db/client';
import { nameRequests, nsRequests } from '@/db/schema';
import { getPublicPod } from '@/lib/pods/queries';
import { approveNameRequest, approveNsRequest, listNameRequests, listNsRequests, rejectNameRequest, rejectNsRequest } from '@/lib/admin/requests';
import { BRAND_REFUSAL } from '@/lib/requests/constants';
import { ADMIN, CNAME, auditActions, auditOf, daysAgo, failOnUpdate, makeDeps, mkLivePod, mkPod, mkUser, nm, podByName } from './helpers';

let db: Db;
let deps: ReturnType<typeof makeDeps>;
beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(() => {
  deps = makeDeps(db);
});

async function mkNs(podId: number, nameservers = ['NS1.Example.com.', ' ns2.example.com'], over: Partial<typeof nsRequests.$inferInsert> = {}) {
  const [r] = await db.insert(nsRequests).values({ podId, nameservers, reason: 'I run my own DNS server', createdAt: daysAgo(1), ...over }).returning();
  return r;
}
async function mkNameReq(userId: number, over: Partial<typeof nameRequests.$inferInsert> = {}) {
  const [r] = await db
    .insert(nameRequests)
    .values({ name: nm('nr'), userId, reason: 'My project is called this', createdAt: daysAgo(1), ...over })
    .returning();
  return r;
}

describe('NS requests', () => {
  it('approve: normalised NS records, host ns, applied through the provider, active, request approved, audit, mail', async () => {
    const u = await mkUser(db);
    // Live before (dns_synced_at set): only the decision is mailed, no "pod live".
    const p = await mkLivePod(deps, u.id, { records: { '@': { CNAME: 'cname.vercel-dns.com' }, _vercel: { TXT: ['vc=1'] } }, dnsSyncedAt: daysAgo(5) });
    const req = await mkNs(p.id);
    expect(await approveNsRequest(deps, ADMIN, req.id, '')).toEqual({ ok: true, status: 'active' });

    const NS = ['ns1.example.com', 'ns2.example.com'];
    const row = await podByName(db, p.name);
    expect(row).toMatchObject({ host: 'ns', records: { '@': { NS } }, status: 'active', dnsError: null });
    expect(deps.dns.calls).toContain(`applyPod:${p.id}`);
    expect(deps.dns.sets.filter((s) => s.podId === p.id)).toEqual([{ relativeName: p.name, type: 'NS', values: NS, podId: p.id }]);
    const [r] = await db.select().from(nsRequests).where(eq(nsRequests.id, req.id));
    expect(r).toMatchObject({ status: 'approved', decidedBy: '@boss', decisionNote: null });
    expect(r.decidedAt).toEqual(new Date('2027-03-01T12:00:00Z'));
    const a = (await auditOf(db, p.name)).find((x) => x.action === 'ns_approve');
    expect(a).toMatchObject({ userId: ADMIN.id, actor: '@boss' });
    expect(a?.after).toEqual({ host: 'ns', records: { '@': { NS } }, request: req.id });
    expect(deps.mailer.sent).toHaveLength(1);
    expect(deps.mailer.sent[0].to).toBe(u.email);
    expect(deps.mailer.sent[0].subject).toMatch(/approved/i);
  });

  it('approve with a DNS failure: request approved, pod pending with dns_error', async () => {
    const u = await mkUser(db);
    const p = await mkLivePod(deps, u.id);
    const req = await mkNs(p.id);
    deps.dns.failNext(1);
    expect(await approveNsRequest(deps, ADMIN, req.id, 'Looks fine')).toEqual({ ok: true, status: 'pending' });
    const row = await podByName(db, p.name);
    expect(row.status).toBe('pending');
    expect(row.dnsError).toBe('Simulated DNS failure');
    expect((await db.select().from(nsRequests).where(eq(nsRequests.id, req.id)))[0].status).toBe('approved');
  });

  it('approve refuses: decided request 409, taken-down pod 409, invalid stored nameservers 400 (nothing changes)', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id);
    const bad = await mkNs(p.id, ['ns1.example.com', 'ns1.example.com']);
    expect(await approveNsRequest(deps, ADMIN, bad.id, '')).toEqual({ ok: false, status: 400, error: 'Each nameserver must be different.' });
    expect((await podByName(db, p.name)).records).toEqual(CNAME);
    await rejectNsRequest(deps, ADMIN, bad.id, 'Duplicate nameservers');
    expect(await approveNsRequest(deps, ADMIN, bad.id, '')).toEqual({ ok: false, status: 409, error: 'This request has already been decided.' });
    const s = await mkPod(db, u.id, { status: 'suspended' });
    const r2 = await mkNs(s.id);
    expect(await approveNsRequest(deps, ADMIN, r2.id, '')).toEqual({ ok: false, status: 409, error: 'This pod is taken down or being deleted.' });
    expect(await approveNsRequest(deps, ADMIN, 99_999_999, '')).toEqual({ ok: false, status: 404, error: 'Request not found.' });
  });

  it('reject: note required, records kept, request rejected with the note, audit and mail', async () => {
    const u = await mkUser(db);
    const p = await mkLivePod(deps, u.id);
    const req = await mkNs(p.id);
    deps.dns.calls = [];
    expect(await rejectNsRequest(deps, ADMIN, req.id, ' ')).toMatchObject({ ok: false, status: 400 });
    expect(await rejectNsRequest(deps, ADMIN, req.id, 'Nameservers do not answer')).toEqual({ ok: true });
    expect((await podByName(db, p.name))).toMatchObject({ host: 'vercel', records: CNAME, status: 'active' });
    expect(deps.dns.calls).toEqual([]);
    const [r] = await db.select().from(nsRequests).where(eq(nsRequests.id, req.id));
    expect(r).toMatchObject({ status: 'rejected', decidedBy: '@boss', decisionNote: 'Nameservers do not answer' });
    expect((await auditOf(db, p.name)).find((x) => x.action === 'ns_reject')?.after).toEqual({ request: req.id, note: 'Nameservers do not answer' });
    expect(deps.mailer.sent).toHaveLength(1);
    expect(deps.mailer.sent[0].text).toContain('Nameservers do not answer');
  });

  it('reject with the brand or trademark preset: the note is stored and the owner mail carries the same words', async () => {
    const u = await mkUser(db);
    const p = await mkLivePod(deps, u.id);
    const req = await mkNs(p.id);
    expect(await rejectNsRequest(deps, ADMIN, req.id, BRAND_REFUSAL.note)).toEqual({ ok: true });
    const [r] = await db.select().from(nsRequests).where(eq(nsRequests.id, req.id));
    expect(r).toMatchObject({ status: 'rejected', decisionNote: BRAND_REFUSAL.note });
    expect(BRAND_REFUSAL.note).toContain(BRAND_REFUSAL.label);
    expect(deps.mailer.sent).toHaveLength(1);
    expect(deps.mailer.sent[0].text).toContain(`Note from Podu: ${BRAND_REFUSAL.note}`);
  });

  it('list: open first, owner login and account age, whether each nameserver resolves', async () => {
    const u = await mkUser(db, { ghCreatedAt: daysAgo(400) });
    const p = await mkPod(db, u.id);
    const req = await mkNs(p.id, ['ns1.good.example', 'ns2.bad.example']);
    const list = await listNsRequests(deps, async (h) => h.includes('good'));
    const item = list.find((x) => x.id === req.id);
    expect(item).toMatchObject({ podName: p.name, owner: u.login, accountAgeDays: 400, status: 'open', reason: 'I run my own DNS server' });
    expect(item?.nameservers).toEqual([{ host: 'ns1.good.example', resolves: true }, { host: 'ns2.bad.example', resolves: false }]);
    const firstClosed = list.findIndex((x) => x.status !== 'open');
    if (firstClosed >= 0) expect(list.slice(firstClosed).every((x) => x.status !== 'open')).toBe(true);
  });
});

describe('name requests', () => {
  it('approve: a reserved pod for the requester with a fresh 14-day clock, no DNS, claim in the public history, request approved, mail', async () => {
    const u = await mkUser(db);
    const req = await mkNameReq(u.id);
    const until = new Date('2027-03-15T12:00:00Z');
    expect(await approveNameRequest(deps, ADMIN, req.id, 'Enjoy')).toEqual({ ok: true, status: 'reserved', reservedUntil: until });
    const p = await podByName(db, req.name);
    expect(p).toMatchObject({ userId: u.id, host: null, records: {}, status: 'reserved', reservedUntil: until, pointedAt: null });
    expect(deps.dns.calls).toEqual([]);
    const rows = await auditOf(db, req.name);
    expect(rows.find((x) => x.action === 'claim')).toMatchObject({ userId: u.id, actor: '@' + u.login, after: { status: 'reserved', reservedUntil: until.toISOString() } });
    expect(rows.find((x) => x.action === 'name_approve')).toMatchObject({ userId: ADMIN.id, actor: '@boss' });
    const pub = await getPublicPod(deps, req.name);
    expect(pub?.status).toBe('reserved');
    expect(pub?.history).toEqual([{ action: 'claimed', at: '2027-03-01T12:00:00.000Z', by: '@' + maskLogin(u.login) }]);
    const [r] = await db.select().from(nameRequests).where(eq(nameRequests.id, req.id));
    expect(r).toMatchObject({ status: 'approved', decidedBy: '@boss', decisionNote: 'Enjoy' });
    // The decision only: "pod live" comes when the requester points it.
    expect(deps.mailer.sent).toHaveLength(1);
    expect(deps.mailer.sent[0]).toMatchObject({ to: u.email });
    expect(deps.mailer.sent[0].subject).toBe(`${req.name}.podu.dev is yours`);
    expect(deps.mailer.sent[0].text).toContain('Your request was approved');
    expect(deps.mailer.sent[0].text).toContain('Note from Podu: Enjoy');
    expect(deps.mailer.sent[0].text).toContain('Point by: 15 March 2027');
    expect(deps.mailer.sent[0].text).toContain(`/pods/${req.name}`);
  });

  it('approve ignores a target stored by an older request: the pod is reserved with no records', async () => {
    const u = await mkUser(db);
    const req = await mkNameReq(u.id, { host: 'vercel', records: { '@': { CNAME: 'x.podu.dev' } } });
    expect(await approveNameRequest(deps, ADMIN, req.id, '')).toMatchObject({ ok: true, status: 'reserved' });
    expect(await podByName(db, req.name)).toMatchObject({ host: null, records: {}, status: 'reserved' });
    expect(deps.dns.calls).toEqual([]);
  });

  it('approve at the limit: 409 "The user is at their pod limit." and nothing is created', async () => {
    const u = await mkUser(db, { podLimit: 1, podLimitReason: 'test' });
    await mkPod(db, u.id);
    const req = await mkNameReq(u.id);
    expect(await approveNameRequest(deps, ADMIN, req.id, '')).toEqual({ ok: false, status: 409, error: 'The user is at their pod limit.' });
    expect(await podByName(db, req.name)).toBeUndefined();
    expect((await db.select().from(nameRequests).where(eq(nameRequests.id, req.id)))[0].status).toBe('open');
  });

  it('approve refuses a banned or too-new requester, a taken name, a decided request', async () => {
    const banned = await mkUser(db, { bannedAt: new Date(), banReason: 'x' });
    expect(await approveNameRequest(deps, ADMIN, (await mkNameReq(banned.id)).id, '')).toEqual({ ok: false, status: 409, error: 'The user is banned.' });
    const young = await mkUser(db, { ghCreatedAt: daysAgo(3) });
    expect(await approveNameRequest(deps, ADMIN, (await mkNameReq(young.id)).id, '')).toEqual({ ok: false, status: 409, error: 'The account is under 30 days old.' });
    const u = await mkUser(db);
    const req = await mkNameReq(u.id);
    await mkPod(db, (await mkUser(db)).id, { name: req.name });
    expect(await approveNameRequest(deps, ADMIN, req.id, '')).toEqual({ ok: false, status: 409, error: 'Taken.' });
    await rejectNameRequest(deps, ADMIN, req.id, 'Already taken');
    expect(await approveNameRequest(deps, ADMIN, req.id, '')).toEqual({ ok: false, status: 409, error: 'This request has already been decided.' });
  });

  it('approve rolls back the pod and both audit rows when the request update fails', async () => {
    const u = await mkUser(db);
    const req = await mkNameReq(u.id);
    const undo = await failOnUpdate(db, 'name_requests', "new.decision_note = 'boom note'");
    try {
      await expect(approveNameRequest(deps, ADMIN, req.id, 'boom note')).rejects.toThrow();
    } finally {
      await undo();
    }
    expect(await podByName(db, req.name)).toBeUndefined();
    expect(await auditOf(db, req.name)).toEqual([]);
    expect(deps.dns.calls).toEqual([]);
    expect(deps.mailer.sent).toEqual([]);
  });

  it('reject: note required, no pod, request rejected, audit, mail', async () => {
    const u = await mkUser(db);
    const req = await mkNameReq(u.id);
    expect(await rejectNameRequest(deps, ADMIN, req.id, 'no')).toMatchObject({ ok: false, status: 400 });
    expect(await rejectNameRequest(deps, ADMIN, req.id, 'Reserved for the platform')).toEqual({ ok: true });
    expect(await podByName(db, req.name)).toBeUndefined();
    const [r] = await db.select().from(nameRequests).where(eq(nameRequests.id, req.id));
    expect(r).toMatchObject({ status: 'rejected', decidedBy: '@boss', decisionNote: 'Reserved for the platform' });
    expect((await auditActions(db, 'name_reject')).at(-1)).toMatchObject({ podName: req.name, actor: '@boss' });
    expect(deps.mailer.sent[0].text).toContain('Reserved for the platform');
  });

  it('list: requester login, account age, pods used of limit', async () => {
    const u = await mkUser(db, { ghCreatedAt: daysAgo(100) });
    await mkPod(db, u.id);
    const req = await mkNameReq(u.id);
    const item = (await listNameRequests(deps)).find((x) => x.id === req.id);
    expect(item).toMatchObject({ name: req.name, requester: u.login, accountAgeDays: 100, podsUsed: 1, podLimit: 15, host: null, records: null, status: 'open' });
  });
});

