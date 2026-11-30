import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { RecordingMailer } from '@/lib/mail/types';
import { auditLog, nsRequests, pods, users } from '@/db/schema';
import type { Db } from '@/db/client';
import type { Deps, SessionUser } from '@/lib/pods/service';
import { createNsRequest, listMyNsRequests } from '@/lib/requests/ns';

const NOW = new Date('2026-11-18T12:00:00Z');
const DAY = 86_400_000;
const REASON = 'Email and sub-names for my project';
const NS = ['ns1.example.com', 'ns2.example.com'];
let db: Db;
let uid = 7000;
let seq = 0;
let mailer: RecordingMailer;
const nm = () => `nsr${++seq}x`;
const resolveAll = vi.fn<(host: string) => Promise<boolean>>(async () => true);

beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(() => {
  mailer = new RecordingMailer();
  resolveAll.mockClear();
  vi.stubEnv('MAIL_ADMIN_TO', 'admin@podu.dev');
});
afterEach(() => vi.unstubAllEnvs());

const deps = (): Deps => ({ db, dns: new FakeDnsProvider(), now: () => NOW, mailer });
async function mkUser(over: Partial<typeof users.$inferInsert> = {}): Promise<SessionUser> {
  const id = ++uid;
  await db.insert(users).values({ id, login: `ns${id}`, ghCreatedAt: new Date(NOW.getTime() - 400 * DAY), ...over });
  return { id, login: `ns${id}` };
}
async function mkPod(u: SessionUser, over: Partial<typeof pods.$inferInsert> = {}): Promise<string> {
  const name = nm();
  await db.insert(pods).values({ name, userId: u.id, host: 'vercel', records: { '@': { CNAME: 'cname.vercel-dns.com' } }, status: 'active', ...over });
  return name;
}
const ask = (u: SessionUser, podName: string, over: Partial<{ nameservers: string[]; reason: string }> = {}, resolve: (h: string) => Promise<boolean> = resolveAll) =>
  createNsRequest(deps(), u, { podName, nameservers: NS, reason: REASON, ...over }, resolve);
const openFor = async (podName: string) => {
  const [p] = await db.select({ id: pods.id }).from(pods).where(eq(pods.name, podName));
  return db.select().from(nsRequests).where(and(eq(nsRequests.podId, p.id), eq(nsRequests.status, 'open')));
};

describe('createNsRequest', () => {
  it('stores an open request, writes an audit row and mails the admin', async () => {
    const u = await mkUser();
    const name = await mkPod(u);
    expect(await ask(u, name)).toEqual({ ok: true });
    const [r] = await openFor(name);
    expect(r).toMatchObject({ nameservers: NS, reason: REASON, status: 'open', decidedBy: null });
    expect(r.createdAt).toEqual(NOW);
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.userId, u.id), eq(auditLog.action, 'ns_request')));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actor: '@' + u.login, podName: name, before: null, after: { nameservers: NS } });
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0].to).toBe('admin@podu.dev');
    expect(mailer.sent[0].subject).toBe(`NS request for ${name}.podu.dev`);
    expect(mailer.sent[0].text).toContain('Nameservers: ns1.example.com');
    expect(mailer.sent[0].text).toContain(REASON);
    expect(resolveAll).toHaveBeenCalledTimes(2);
  });

  it('normalises nameservers (trim, lower case, no trailing dot) before validation and storage, and the pod name', async () => {
    const u = await mkUser();
    const name = await mkPod(u);
    expect(await ask(u, `  ${name.toUpperCase()} `, { nameservers: [' NS1.Example.COM. ', 'ns2.example.com.'] })).toEqual({ ok: true });
    expect((await openFor(name))[0].nameservers).toEqual(NS);
    expect(resolveAll.mock.calls.map((c) => (c as unknown[])[0])).toEqual(NS);
  });

  it('two spellings of one nameserver count as the same one', async () => {
    const u = await mkUser();
    const r = await ask(u, await mkPod(u), { nameservers: ['ns1.example.com', 'NS1.example.com.'] });
    expect(r).toEqual({ ok: false, status: 400, error: 'Each nameserver must be different.' });
  });

  it.each([
    [['ns1.example.com'], 'Enter 2 to 6 nameservers.'],
    [['a.example.com', 'b.example.com', 'c.example.com', 'd.example.com', 'e.example.com', 'f.example.com', 'g.example.com'], 'Enter 2 to 6 nameservers.'],
    [['ns1.example.com', 'ns1.podu.dev'], "Nameservers can't be under podu.dev."],
    [['ns1.example.com', 'podu.dev'], "Nameservers can't be under podu.dev."],
    [['ns1.example.com', '203.0.113.5'], 'Each nameserver must be a host name like ns1.example.com.'],
    [['ns1.example.com', 'not a host'], 'Each nameserver must be a host name like ns1.example.com.'],
  ])('refuses %j with 400 "%s" and asks DNS nothing', async (nameservers, error) => {
    const u = await mkUser();
    const name = await mkPod(u);
    expect(await ask(u, name, { nameservers })).toEqual({ ok: false, status: 400, error });
    expect(resolveAll).not.toHaveBeenCalled();
    expect(await openFor(name)).toHaveLength(0);
  });

  it('a nameserver that does not resolve: 400 naming it', async () => {
    const u = await mkUser();
    const name = await mkPod(u);
    const resolve = vi.fn(async (h: string) => h !== 'ns2.example.com');
    const r = await ask(u, name, { nameservers: ['ns1.example.com', 'NS2.example.com.'] }, resolve);
    expect(r).toEqual({ ok: false, status: 400, error: "We couldn't find ns2.example.com. Check the spelling." });
    expect(await openFor(name)).toHaveLength(0);
    expect(mailer.sent).toHaveLength(0);
  });

  it.each([
    ['short', 'too short '],
    ['long', 'x'.repeat(501)],
  ])('reason too %s: 400', async (_k, reason) => {
    const u = await mkUser();
    expect(await ask(u, await mkPod(u), { reason })).toEqual({ ok: false, status: 400, error: 'Tell us why in 10 to 500 characters.' });
  });

  it('stores the reason trimmed', async () => {
    const u = await mkUser();
    const name = await mkPod(u);
    expect(await ask(u, name, { reason: `   ${REASON}   ` })).toEqual({ ok: true });
    expect((await openFor(name))[0].reason).toBe(REASON);
  });

  it("another user's pod or a missing pod: 404", async () => {
    const owner = await mkUser();
    const name = await mkPod(owner);
    const other = await mkUser();
    expect(await ask(other, name)).toEqual({ ok: false, status: 404, error: 'Pod not found.' });
    expect(await ask(other, 'nosuchpod')).toEqual({ ok: false, status: 404, error: 'Pod not found.' });
    expect(await openFor(name)).toHaveLength(0);
  });

  it('a suspended pod: 403 takedown message; a deleting pod: 409', async () => {
    const u = await mkUser();
    expect(await ask(u, await mkPod(u, { status: 'suspended' }))).toEqual({ ok: false, status: 403, error: 'This pod was taken down. Contact abuse@podu.dev.' });
    expect(await ask(u, await mkPod(u, { status: 'deleting' }))).toEqual({ ok: false, status: 409, error: 'This pod is being deleted.' });
  });

  it('a banned user: 403', async () => {
    const u = await mkUser({ bannedAt: NOW });
    expect(await ask(u, await mkPod(u))).toEqual({ ok: false, status: 403, error: "Your account can't send requests." });
  });

  it('a second open request for one pod: 409, the first is kept', async () => {
    const u = await mkUser();
    const name = await mkPod(u);
    expect(await ask(u, name)).toEqual({ ok: true });
    expect(await ask(u, name, { nameservers: ['ns3.example.com', 'ns4.example.com'] })).toEqual({ ok: false, status: 409, error: 'This pod already has an open request.' });
    const open = await openFor(name);
    expect(open).toHaveLength(1);
    expect(open[0].nameservers).toEqual(NS);
    expect(mailer.sent).toHaveLength(1);
  });

  it('a second request for a pod with an open one is refused before any nameserver lookup', async () => {
    const u = await mkUser();
    const name = await mkPod(u);
    expect(await ask(u, name)).toEqual({ ok: true });
    const resolve = vi.fn(async () => true);
    expect(await ask(u, name, { nameservers: ['ns3.example.com', 'ns4.example.com'] }, resolve)).toEqual({ ok: false, status: 409, error: 'This pod already has an open request.' });
    expect(resolve).not.toHaveBeenCalled();
  });

  it('parallel requests for one pod: one succeeds, one gets 409', async () => {
    const u = await mkUser();
    const name = await mkPod(u);
    const rs = await Promise.all([ask(u, name), ask(u, name)]);
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    expect(rs.find((r) => !r.ok)).toEqual({ ok: false, status: 409, error: 'This pod already has an open request.' });
  });

  it('a decided request does not block a new one', async () => {
    const u = await mkUser();
    const name = await mkPod(u);
    expect(await ask(u, name)).toEqual({ ok: true });
    const [open] = await openFor(name);
    await db.update(nsRequests).set({ status: 'rejected', decidedAt: NOW, decidedBy: '@admin' }).where(eq(nsRequests.id, open.id));
    expect(await ask(u, name)).toEqual({ ok: true });
  });

  it('a pod already on its own nameservers may ask for different ones', async () => {
    const u = await mkUser();
    const name = await mkPod(u, { host: 'ns', records: { '@': { NS } } });
    expect(await ask(u, name, { nameservers: ['ns1.other.net', 'ns2.other.net'] })).toEqual({ ok: true });
    expect((await openFor(name))[0].nameservers).toEqual(['ns1.other.net', 'ns2.other.net']);
  });

  it('without MAIL_ADMIN_TO nothing is mailed and the request still succeeds', async () => {
    vi.stubEnv('MAIL_ADMIN_TO', '');
    const u = await mkUser();
    expect(await ask(u, await mkPod(u))).toEqual({ ok: true });
    expect(mailer.sent).toHaveLength(0);
  });

  it('a mailer that throws never fails the request', async () => {
    const u = await mkUser();
    const name = await mkPod(u);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const d = { ...deps(), mailer: { send: async () => { throw new Error('boom secret'); } } };
    expect(await createNsRequest(d, u, { podName: name, nameservers: NS, reason: REASON }, resolveAll)).toEqual({ ok: true });
    expect(err).toHaveBeenCalled();
    expect(JSON.stringify(err.mock.calls)).not.toContain('boom secret');
    err.mockRestore();
    expect(await openFor(name)).toHaveLength(1);
  });
});

describe('listMyNsRequests', () => {
  it('open requests and those decided in the last 30 days, for my pods only, newest first', async () => {
    const u = await mkUser();
    const [a, b, c] = [await mkPod(u), await mkPod(u), await mkPod(u)];
    const ids: Record<string, number> = {};
    for (const n of [a, b, c]) ids[n] = (await db.select({ id: pods.id }).from(pods).where(eq(pods.name, n)))[0].id;
    await db.insert(nsRequests).values([
      { podId: ids[a], nameservers: NS, reason: REASON, createdAt: new Date(NOW.getTime() - 2 * DAY) },
      { podId: ids[b], nameservers: NS, reason: REASON, status: 'rejected', decisionNote: 'Use TXT instead.', decidedBy: '@admin', createdAt: new Date(NOW.getTime() - 5 * DAY), decidedAt: new Date(NOW.getTime() - 3 * DAY) },
      { podId: ids[c], nameservers: NS, reason: REASON, status: 'approved', decidedBy: '@admin', createdAt: new Date(NOW.getTime() - 50 * DAY), decidedAt: new Date(NOW.getTime() - 31 * DAY) },
    ]);
    const other = await mkUser();
    await ask(other, await mkPod(other));
    const list = await listMyNsRequests(deps(), u);
    expect(list).toEqual([
      { podName: a, nameservers: NS, status: 'open', decisionNote: null, createdAt: new Date(NOW.getTime() - 2 * DAY).toISOString(), decidedAt: null },
      { podName: b, nameservers: NS, status: 'rejected', decisionNote: 'Use TXT instead.', createdAt: new Date(NOW.getTime() - 5 * DAY).toISOString(), decidedAt: new Date(NOW.getTime() - 3 * DAY).toISOString() },
    ]);
  });
});
