import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { RecordingMailer } from '@/lib/mail/types';
import { auditLog, mxRequests, nsRequests, pods, users } from '@/db/schema';
import type { Db } from '@/db/client';
import type { Deps, SessionUser } from '@/lib/pods/service';
import { createMxRequest, listMyMxRequests, type MxRequestInput } from '@/lib/requests/mx';
import { MX_NEEDS_SERVER } from '@/lib/requests/mx-rules';

const NOW = new Date('2026-11-18T12:00:00Z');
const DAY = 86_400_000;
const REASON = 'Team email for my project';
const MAIL = [{ priority: 10, host: 'mx.zoho.eu' }, { priority: 20, host: 'mx2.zoho.eu' }];
const A = { '@': { A: ['8.8.8.8'] } };
let db: Db;
let uid = 9100;
let seq = 0;
let mailer: RecordingMailer;
let dns: FakeDnsProvider;
const nm = () => `mxr${++seq}x`;

beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(() => {
  mailer = new RecordingMailer();
  dns = new FakeDnsProvider();
  vi.stubEnv('MAIL_ADMIN_TO', 'admin@podu.dev');
});
afterEach(() => vi.unstubAllEnvs());

const deps = (): Deps => ({ db, dns, now: () => NOW, mailer });
async function mkUser(over: Partial<typeof users.$inferInsert> = {}): Promise<SessionUser> {
  const id = ++uid;
  await db.insert(users).values({ id, login: `mx${id}`, ghCreatedAt: new Date(NOW.getTime() - 400 * DAY), ...over });
  return { id, login: `mx${id}` };
}
async function mkPod(u: SessionUser, over: Partial<typeof pods.$inferInsert> = {}): Promise<string> {
  const name = nm();
  await db.insert(pods).values({ name, userId: u.id, host: 'server', records: A, status: 'active', ...over });
  return name;
}
const ask = (u: SessionUser, podName: string, over: Partial<MxRequestInput> = {}) =>
  createMxRequest(deps(), u, { podName, mailServers: MAIL, provider: 'Zoho Mail', reason: REASON, ...over });
const openFor = async (podName: string) => {
  const [p] = await db.select({ id: pods.id }).from(pods).where(eq(pods.name, podName));
  return db.select().from(mxRequests).where(and(eq(mxRequests.podId, p.id), eq(mxRequests.status, 'open')));
};

describe('createMxRequest', () => {
  it('stores an open request, writes an audit row, mails the admin and leaves the pod and DNS untouched', async () => {
    const u = await mkUser();
    const name = await mkPod(u);
    expect(await ask(u, name)).toEqual({ ok: true });
    const [r] = await openFor(name);
    expect(r).toMatchObject({ mailServers: MAIL, provider: 'Zoho Mail', reason: REASON, status: 'open', decidedBy: null });
    expect(r.createdAt).toEqual(NOW);
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.userId, u.id), eq(auditLog.action, 'mx_request')));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actor: '@' + u.login, podName: name, before: null, after: { mailServers: MAIL, provider: 'Zoho Mail' } });
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]).toMatchObject({ to: 'admin@podu.dev', subject: `Email (MX) request for ${name}.podu.dev` });
    expect(mailer.sent[0].text).toContain('Mail servers: 10 mx.zoho.eu');
    expect(mailer.sent[0].text).toContain('Zoho Mail');
    const [p] = await db.select().from(pods).where(eq(pods.name, name));
    expect(p.records).toEqual(A);
    expect(dns.calls).toEqual([]);
  });

  it('normalises mail server hosts, provider and reason before they are stored', async () => {
    const u = await mkUser();
    const name = await mkPod(u);
    const r = await ask(u, ` ${name.toUpperCase()} `, { mailServers: [{ priority: 5, host: ' MX.Example.com. ' }], provider: '  Fastmail ', reason: `  ${REASON}  ` });
    expect(r).toEqual({ ok: true });
    expect((await openFor(name))[0]).toMatchObject({ mailServers: [{ priority: 5, host: 'mx.example.com' }], provider: 'Fastmail', reason: REASON });
  });

  it('mail servers follow the MX record rules, with their messages', async () => {
    const u = await mkUser();
    const name = await mkPod(u);
    const six = Array.from({ length: 6 }, (_, i) => ({ priority: i, host: `mx${i}.example.com` }));
    expect(await ask(u, name, { mailServers: [] })).toEqual({ ok: false, status: 400, error: 'Add 1 to 5 MX records.' });
    expect(await ask(u, name, { mailServers: six })).toEqual({ ok: false, status: 400, error: 'Add 1 to 5 MX records.' });
    expect(await ask(u, name, { mailServers: [{ priority: 10, host: '203.0.113.5' }] })).toEqual({ ok: false, status: 400, error: 'An MX record points at a host name, not an IP address.' });
    expect(await ask(u, name, { mailServers: [{ priority: 10, host: 'mail.podu.dev' }] })).toEqual({ ok: false, status: 400, error: "A mail server can't be a podu.dev address." });
    expect(await ask(u, name, { mailServers: [{ priority: 70000, host: 'mx.example.com' }] })).toEqual({ ok: false, status: 400, error: 'An MX priority is a whole number from 0 to 65535.' });
    expect(await ask(u, name, { mailServers: [{ priority: 1, host: 'mx.example.com' }, { priority: 2, host: 'MX.example.com' }] })).toEqual({ ok: false, status: 400, error: 'Each mail server must be different.' });
    expect(await openFor(name)).toEqual([]);
  });

  it('provider and reason are required with their lengths', async () => {
    const u = await mkUser();
    const name = await mkPod(u);
    const providerMsg = { ok: false, status: 400, error: 'Name your email provider in 2 to 60 characters.' };
    expect(await ask(u, name, { provider: ' ' })).toEqual(providerMsg);
    expect(await ask(u, name, { provider: 'x'.repeat(61) })).toEqual(providerMsg);
    expect(await ask(u, name, { provider: 'Zoho\u0007Mail' })).toEqual(providerMsg);
    expect(await ask(u, name, { reason: 'short' })).toEqual({ ok: false, status: 400, error: 'Tell us why in 10 to 500 characters.' });
    expect(await openFor(name)).toEqual([]);
  });

  it('a pod on a CNAME host or on its own nameservers: 400 asking for A records first', async () => {
    const u = await mkUser();
    const cname = await mkPod(u, { host: 'vercel', records: { '@': { CNAME: 'cname.vercel-dns.com' } } });
    const ns = await mkPod(u, { host: 'ns', records: { '@': { NS: ['ns1.example.com', 'ns2.example.com'] } } });
    expect(await ask(u, cname)).toEqual({ ok: false, status: 400, error: MX_NEEDS_SERVER });
    expect(await ask(u, ns)).toEqual({ ok: false, status: 400, error: MX_NEEDS_SERVER });
    expect(mailer.sent).toEqual([]);
  });

  it("another user's pod or a missing pod: 404", async () => {
    const owner = await mkUser();
    const other = await mkUser();
    const name = await mkPod(owner);
    expect(await ask(other, name)).toEqual({ ok: false, status: 404, error: 'Pod not found.' });
    expect(await ask(other, 'nopodhere')).toEqual({ ok: false, status: 404, error: 'Pod not found.' });
    expect(await openFor(name)).toEqual([]);
  });

  it('a suspended pod: 403 takedown message; a deleting pod: 409; a banned user: 403', async () => {
    const u = await mkUser();
    expect(await ask(u, await mkPod(u, { status: 'suspended' }))).toEqual({ ok: false, status: 403, error: 'This pod was taken down. Contact abuse@podu.dev.' });
    expect(await ask(u, await mkPod(u, { status: 'deleting' }))).toEqual({ ok: false, status: 409, error: 'This pod is being deleted.' });
    const banned = await mkUser({ bannedAt: NOW });
    expect(await ask(banned, await mkPod(banned))).toEqual({ ok: false, status: 403, error: "Your account can't send requests." });
  });

  it('a second open request for one pod: 409, the first is kept; parallel requests give one success', async () => {
    const u = await mkUser();
    const name = await mkPod(u);
    expect(await ask(u, name)).toEqual({ ok: true });
    expect(await ask(u, name, { provider: 'Other Mail' })).toEqual({ ok: false, status: 409, error: 'This pod already has an open request.' });
    expect((await openFor(name)).map((r) => r.provider)).toEqual(['Zoho Mail']);

    const racing = await mkPod(u);
    const results = await Promise.all([ask(u, racing), ask(u, racing)]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.find((r) => !r.ok)).toEqual({ ok: false, status: 409, error: 'This pod already has an open request.' });
  });

  it('an open NS request does not block an MX request, and a decided MX request does not block a new one', async () => {
    const u = await mkUser();
    const name = await mkPod(u);
    const [p] = await db.select({ id: pods.id }).from(pods).where(eq(pods.name, name));
    await db.insert(nsRequests).values({ podId: p.id, nameservers: ['ns1.example.com', 'ns2.example.com'], reason: REASON });
    expect(await ask(u, name)).toEqual({ ok: true });
    await db.update(mxRequests).set({ status: 'rejected', decidedAt: NOW }).where(eq(mxRequests.status, 'open'));
    expect(await ask(u, name)).toEqual({ ok: true });
  });

  it('a pod that already has MX may ask for different mail servers', async () => {
    const u = await mkUser();
    const name = await mkPod(u, { records: { '@': { A: ['8.8.8.8'], MX: [{ priority: 10, host: 'old.example.com' }] } } });
    expect(await ask(u, name)).toEqual({ ok: true });
  });
});

describe('listMyMxRequests', () => {
  it('open requests and those decided in the last 30 days, for my pods only, newest first', async () => {
    const u = await mkUser();
    const other = await mkUser();
    const a = await mkPod(u);
    const b = await mkPod(u);
    const c = await mkPod(u);
    const theirs = await mkPod(other);
    const id = async (n: string) => (await db.select({ id: pods.id }).from(pods).where(eq(pods.name, n)))[0].id;
    const base = { mailServers: MAIL, provider: 'Zoho Mail', reason: REASON };
    await db.insert(mxRequests).values([
      { ...base, podId: await id(a), status: 'open', createdAt: new Date(NOW.getTime() - DAY) },
      { ...base, podId: await id(b), status: 'rejected', decisionNote: 'No mail server answers', createdAt: new Date(NOW.getTime() - 3 * DAY), decidedAt: new Date(NOW.getTime() - 2 * DAY) },
      { ...base, podId: await id(c), status: 'approved', createdAt: new Date(NOW.getTime() - 40 * DAY), decidedAt: new Date(NOW.getTime() - 31 * DAY) },
      { ...base, podId: await id(theirs), status: 'open', createdAt: NOW },
    ]);
    const list = await listMyMxRequests(deps(), u);
    expect(list).toEqual([
      { podName: a, mailServers: MAIL, provider: 'Zoho Mail', status: 'open', decisionNote: null, createdAt: new Date(NOW.getTime() - DAY).toISOString(), decidedAt: null },
      {
        podName: b,
        mailServers: MAIL,
        provider: 'Zoho Mail',
        status: 'rejected',
        decisionNote: 'No mail server answers',
        createdAt: new Date(NOW.getTime() - 3 * DAY).toISOString(),
        decidedAt: new Date(NOW.getTime() - 2 * DAY).toISOString(),
      },
    ]);
  });
});
