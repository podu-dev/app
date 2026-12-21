import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import type { Db } from '@/db/client';
import { mxRequests } from '@/db/schema';
import { approveMxRequest, listMxRequests, rejectMxRequest } from '@/lib/admin/mx-requests';
import type { PodRecords } from '@/lib/pods/records';
import { BRAND_REFUSAL } from '@/lib/requests/constants';
import { ADMIN, auditOf, daysAgo, makeDeps, mkPod, mkUser, podByName } from './helpers';

const A: PodRecords = { '@': { A: ['8.8.8.8'] }, _verify: { TXT: ['token=1'] } };
const MAIL = [{ priority: 10, host: 'mx.zoho.eu' }, { priority: 20, host: 'mx2.zoho.eu' }];
let db: Db;
let deps: ReturnType<typeof makeDeps>;
beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(() => {
  deps = makeDeps(db);
});

/** A pod on A records whose DNS is really in the fake provider. */
async function mkServerPod(userId: number, over: Parameters<typeof mkPod>[2] = {}) {
  const p = await mkPod(db, userId, { host: 'server', records: A, ...over });
  await deps.dns.applyPod(p.id, p.name, [
    { relativeName: p.name, type: 'A', values: ['8.8.8.8'] },
    { relativeName: `_verify.${p.name}`, type: 'TXT', values: ['token=1'] },
  ]);
  return p;
}
async function mkMx(podId: number, over: Partial<typeof mxRequests.$inferInsert> = {}) {
  const [r] = await db.insert(mxRequests).values({ podId, mailServers: MAIL, provider: 'Zoho Mail', reason: 'Team email for my project', createdAt: daysAgo(1), ...over }).returning();
  return r;
}
const reqRow = async (id: number) => (await db.select().from(mxRequests).where(eq(mxRequests.id, id)))[0];
const mxSets = (podId: number) => deps.dns.sets.filter((s) => s.podId === podId && s.type === 'MX');

describe('MX requests: approve', () => {
  it('writes MX next to the A records through the provider, pod active, request approved, audit and mail', async () => {
    const u = await mkUser(db);
    const p = await mkServerPod(u.id);
    const req = await mkMx(p.id);
    expect(await approveMxRequest(deps, ADMIN, req.id, '')).toEqual({ ok: true, status: 'active' });

    const records = { '@': { A: ['8.8.8.8'], MX: MAIL }, _verify: { TXT: ['token=1'] } };
    expect(await podByName(db, p.name)).toMatchObject({ host: 'server', records, status: 'active', dnsError: null });
    expect(mxSets(p.id)).toEqual([{ relativeName: p.name, type: 'MX', values: ['10 mx.zoho.eu', '20 mx2.zoho.eu'], podId: p.id }]);
    expect(deps.dns.sets.filter((s) => s.podId === p.id).map((s) => s.type).sort()).toEqual(['A', 'MX', 'TXT']);
    expect(await reqRow(req.id)).toMatchObject({ status: 'approved', decidedBy: '@boss', decisionNote: null });
    const a = (await auditOf(db, p.name)).find((x) => x.action === 'mx_approve');
    expect(a).toMatchObject({ userId: ADMIN.id, actor: '@boss', before: { host: 'server', records: A } });
    expect(a?.after).toEqual({ host: 'server', records, request: req.id });
    expect(deps.mailer.sent).toHaveLength(1);
    expect(deps.mailer.sent[0]).toMatchObject({ to: u.email, subject: `Email (MX) records approved for ${p.name}.podu.dev` });
  });

  it('replaces MX the pod already had', async () => {
    const u = await mkUser(db);
    const p = await mkServerPod(u.id, { records: { '@': { A: ['8.8.8.8'], MX: [{ priority: 5, host: 'old.example.com' }] } } });
    const req = await mkMx(p.id, { mailServers: [{ priority: 1, host: 'new.example.com' }] });
    expect(await approveMxRequest(deps, ADMIN, req.id, 'Checked the provider')).toEqual({ ok: true, status: 'active' });
    expect((await podByName(db, p.name)).records).toEqual({ '@': { A: ['8.8.8.8'], MX: [{ priority: 1, host: 'new.example.com' }] } });
    expect(mxSets(p.id)).toEqual([{ relativeName: p.name, type: 'MX', values: ['1 new.example.com'], podId: p.id }]);
    expect(deps.mailer.sent[0].text).toContain('Checked the provider');
  });

  it('a retryable DNS failure: request approved, pod pending with dns_error for the sync', async () => {
    const u = await mkUser(db);
    const p = await mkServerPod(u.id);
    const req = await mkMx(p.id);
    deps.dns.failNext(1);
    expect(await approveMxRequest(deps, ADMIN, req.id, '')).toEqual({ ok: true, status: 'pending' });
    expect(await podByName(db, p.name)).toMatchObject({ status: 'pending', dnsError: 'Simulated DNS failure' });
    expect((await reqRow(req.id)).status).toBe('approved');
  });

  it('a permanent DNS refusal: old records back as pending, request open again, audited, no mail', async () => {
    const u = await mkUser(db);
    const p = await mkServerPod(u.id);
    const req = await mkMx(p.id);
    deps.dns.failAfterWrites(0, false);
    expect(await approveMxRequest(deps, ADMIN, req.id, '')).toEqual({
      ok: false,
      status: 409,
      error: 'The DNS provider refused these MX records: they could not be written. The pod keeps its old records and the request is open again.',
    });
    expect(await podByName(db, p.name)).toMatchObject({ records: A, status: 'pending' });
    expect(await reqRow(req.id)).toMatchObject({ status: 'open', decidedBy: null, decidedAt: null });
    expect((await auditOf(db, p.name)).map((x) => x.action)).toContain('mx_approve_failed');
    expect(deps.mailer.sent).toEqual([]);
  });

  it('re-checks at decision time: pod moved to a CNAME, taken down, owner banned, decided, missing (nothing written)', async () => {
    const u = await mkUser(db);
    const moved = await mkPod(db, u.id); // on a CNAME now
    const r1 = await mkMx(moved.id);
    expect(await approveMxRequest(deps, ADMIN, r1.id, '')).toEqual({ ok: false, status: 409, error: 'This pod no longer points at A records, so MX records cannot sit next to it.' });
    const down = await mkPod(db, u.id, { host: 'server', records: A, status: 'suspended' });
    const r2 = await mkMx(down.id);
    expect(await approveMxRequest(deps, ADMIN, r2.id, '')).toEqual({ ok: false, status: 409, error: 'This pod is taken down or being deleted.' });
    const banned = await mkUser(db, { bannedAt: daysAgo(1) });
    const bp = await mkPod(db, banned.id, { host: 'server', records: A });
    const r3 = await mkMx(bp.id);
    expect(await approveMxRequest(deps, ADMIN, r3.id, '')).toEqual({ ok: false, status: 409, error: 'The owner is banned.' });
    const ok = await mkServerPod(u.id);
    const r4 = await mkMx(ok.id);
    await rejectMxRequest(deps, ADMIN, r4.id, 'Not a real provider');
    expect(await approveMxRequest(deps, ADMIN, r4.id, '')).toEqual({ ok: false, status: 409, error: 'This request has already been decided.' });
    expect(await approveMxRequest(deps, ADMIN, 99_999_999, '')).toEqual({ ok: false, status: 404, error: 'Request not found.' });
    for (const p of [moved, down, bp, ok]) expect(mxSets(p.id)).toEqual([]);
    for (const r of [r1, r2, r3]) expect((await reqRow(r.id)).status).toBe('open');
  });
});

describe('MX requests: refuse', () => {
  it('note required; nothing written to DNS; records kept; request rejected with the note; audit and mail', async () => {
    const u = await mkUser(db);
    const p = await mkServerPod(u.id);
    const req = await mkMx(p.id);
    deps.dns.calls = [];
    expect(await rejectMxRequest(deps, ADMIN, req.id, ' ')).toMatchObject({ ok: false, status: 400 });
    expect(await rejectMxRequest(deps, ADMIN, req.id, 'The mail servers do not answer')).toEqual({ ok: true });
    expect(deps.dns.calls).toEqual([]);
    expect(mxSets(p.id)).toEqual([]);
    expect(await podByName(db, p.name)).toMatchObject({ records: A, status: 'active' });
    expect(await reqRow(req.id)).toMatchObject({ status: 'rejected', decidedBy: '@boss', decisionNote: 'The mail servers do not answer' });
    expect((await auditOf(db, p.name)).find((x) => x.action === 'mx_reject')?.after).toEqual({ request: req.id, note: 'The mail servers do not answer' });
    expect(deps.mailer.sent).toHaveLength(1);
    expect(deps.mailer.sent[0].subject).toBe(`Email (MX) request for ${p.name}.podu.dev not approved`);
    expect(deps.mailer.sent[0].text).toContain('The mail servers do not answer');
    expect(await rejectMxRequest(deps, ADMIN, req.id, 'Again')).toEqual({ ok: false, status: 409, error: 'This request has already been decided.' });
  });

  it('with the brand or trademark preset: the note is stored and the owner mail carries the same words', async () => {
    const u = await mkUser(db);
    const p = await mkServerPod(u.id);
    const req = await mkMx(p.id);
    expect(await rejectMxRequest(deps, ADMIN, req.id, BRAND_REFUSAL.note)).toEqual({ ok: true });
    expect(await reqRow(req.id)).toMatchObject({ status: 'rejected', decisionNote: BRAND_REFUSAL.note });
    expect(BRAND_REFUSAL.note).toContain(BRAND_REFUSAL.label);
    expect(deps.mailer.sent).toHaveLength(1);
    expect(deps.mailer.sent[0].text).toContain(`Note from Podu: ${BRAND_REFUSAL.note}`);
  });
});

describe('MX requests: list', () => {
  it('open first, with owner, account age, provider, mail servers and whether the pod is still on A records', async () => {
    const u = await mkUser(db, { ghCreatedAt: daysAgo(400) });
    const p = await mkServerPod(u.id);
    const req = await mkMx(p.id);
    const list = await listMxRequests(deps);
    expect(list.find((x) => x.id === req.id)).toMatchObject({
      podName: p.name,
      podOnA: true,
      podTarget: ['8.8.8.8'],
      owner: u.login,
      accountAgeDays: 400,
      mailServers: MAIL,
      provider: 'Zoho Mail',
      status: 'open',
    });
    const firstClosed = list.findIndex((x) => x.status !== 'open');
    if (firstClosed >= 0) expect(list.slice(firstClosed).every((x) => x.status !== 'open')).toBe(true);
  });
});
