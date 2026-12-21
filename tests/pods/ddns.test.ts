/**
 * Automatic IP updates: the token (format, hash only, constant-time compare), who may make and remove it, and the update
 * itself through the owner's edit path (fake DNS, audit, retargeted_at, the hourly limit shared with manual edits).
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { timingSafeEqual } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { auditLog, nsRequests, podDdnsTokens, pods, users } from '@/db/schema';
import type { Db } from '@/db/client';
import { takedown } from '@/lib/admin/moderation';
import { approveNsRequest } from '@/lib/admin/requests';
import { releasePod, suspendForSafeBrowsing } from '@/lib/cron/release';
import { createDdnsToken, ddnsStatus, ddnsUpdate, deleteDdnsToken, DDNS_CALLS_PER_HOUR, DDNS_NEEDS_ONE_A, pickAddress } from '@/lib/pods/ddns';
import { DDNS_TOKEN_RE, hashDdnsToken, newDdnsToken, sameHash } from '@/lib/pods/ddns-token';
import { claimPod, deletePod, LIMITS, updatePod, type Deps, type SessionUser } from '@/lib/pods/service';

vi.mock('node:crypto', async (orig) => {
  const actual = await orig<typeof import('node:crypto')>();
  return { ...actual, default: actual, timingSafeEqual: vi.fn(actual.timingSafeEqual) };
});

const START = new Date('2027-03-01T12:00:00Z');
const DAY = 86_400_000;
const MIN = 60_000;
let db: Db;
let uid = 52_000;
let seq = 0;
let now = START;
const nm = () => `home${++seq}`;

beforeAll(async () => {
  db = await createTestDb();
});

async function mkUser(): Promise<SessionUser> {
  const id = ++uid;
  const login = `ddns${id}`;
  await db.insert(users).values({ id, login, ghCreatedAt: new Date(START.getTime() - 400 * DAY) });
  return { id, login };
}
function mkDeps(over: Partial<Deps> = {}) {
  const dns = new FakeDnsProvider();
  return { dns, deps: { db, dns, now: () => now, ...over } as Deps };
}
const row = async (name: string) => (await db.select().from(pods).where(eq(pods.name, name)))[0];
const tokenRow = async (podId: number) => (await db.select().from(podDdnsTokens).where(eq(podDdnsTokens.podId, podId)))[0];

/** A user with a pod pointed at one address and automatic updates on. */
async function homePod(deps: Deps, ip = '8.8.4.10', u?: SessionUser) {
  const user = u ?? (await mkUser());
  const name = nm();
  expect(await claimPod(deps, user, { name })).toMatchObject({ ok: true });
  expect(await updatePod(deps, user, name, { host: 'server', target: ip })).toMatchObject({ ok: true, status: 'active' });
  const t = await createDdnsToken(deps, user, name);
  if (!t.ok) throw new Error(t.error);
  return { user, name, token: t.token, pod: await row(name) };
}
const aOf = (dns: FakeDnsProvider, name: string) => dns.sets.find((s) => s.relativeName === name && s.type === 'A')?.values;

describe('the token', () => {
  it('is podu_ddns_ and 32 base62 characters, random each time; only its SHA-256 hex digest is stored', async () => {
    const a = newDdnsToken();
    const b = newDdnsToken();
    expect(a).toMatch(DDNS_TOKEN_RE);
    expect(a).not.toBe(b);
    expect(hashDdnsToken(a)).toMatch(/^[0-9a-f]{64}$/);
    const { deps } = mkDeps();
    const { pod, token } = await homePod(deps);
    const stored = await tokenRow(pod.id);
    expect(stored.tokenHash).toBe(hashDdnsToken(token));
    expect(JSON.stringify(stored)).not.toContain(token);
  });

  it('sameHash compares with crypto.timingSafeEqual, and only equal-length values', async () => {
    const spy = vi.mocked(timingSafeEqual);
    spy.mockClear();
    expect(sameHash('ab', 'ab')).toBe(true);
    expect(sameHash('ab', 'ac')).toBe(false);
    expect(sameHash('ab', 'abc')).toBe(false);
    // Called for the two equal-length pairs only (a different length never reaches it, so it can't throw).
    expect(spy).toHaveBeenCalledTimes(2);
    // and the update path uses it on every token it finds.
    const { deps } = mkDeps();
    const { token } = await homePod(deps);
    spy.mockClear();
    await ddnsUpdate(deps, { token, sent: null, caller: null });
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it('no audit row carries the token or its hash', async () => {
    const { deps } = mkDeps();
    const { name, token } = await homePod(deps);
    expect((await ddnsUpdate(deps, { token, sent: '8.8.4.77', caller: null })).code).toBe('good');
    const rows = await db.select().from(auditLog).where(eq(auditLog.podName, name));
    const text = JSON.stringify(rows);
    expect(text).not.toContain(token);
    expect(text).not.toContain(hashDdnsToken(token));
    expect(rows.map((r) => r.action)).toEqual(expect.arrayContaining(['ddns_on', 'update']));
  });
});

describe('making and removing a token', () => {
  it('owner only: another user and no such pod both answer 404', async () => {
    const { deps } = mkDeps();
    const { name } = await homePod(deps);
    const other = await mkUser();
    expect(await createDdnsToken(deps, other, name)).toMatchObject({ ok: false, status: 404 });
    expect(await createDdnsToken(deps, other, 'no-such-pod')).toMatchObject({ ok: false, status: 404 });
    expect(await deleteDdnsToken(deps, other, name)).toMatchObject({ ok: false, status: 404 });
  });

  it('needs exactly one A record: CNAME, two addresses and a reserved pod are refused', async () => {
    const { deps } = mkDeps();
    const u = await mkUser();
    const cname = nm();
    await claimPod(deps, u, { name: cname });
    expect(await createDdnsToken(deps, u, cname)).toEqual({ ok: false, status: 409, error: DDNS_NEEDS_ONE_A });
    await updatePod(deps, u, cname, { host: 'vercel', target: 'cname.vercel-dns.com' });
    expect(await createDdnsToken(deps, u, cname)).toEqual({ ok: false, status: 409, error: DDNS_NEEDS_ONE_A });
    const two = nm();
    await claimPod(deps, u, { name: two });
    await updatePod(deps, u, two, { host: 'server', target: '8.8.4.10, 8.8.4.11' });
    expect(await createDdnsToken(deps, u, two)).toEqual({ ok: false, status: 409, error: DDNS_NEEDS_ONE_A });
  });

  it('a banned owner and a taken-down pod are refused', async () => {
    const { deps } = mkDeps();
    const { user, name, pod } = await homePod(deps);
    await db.update(pods).set({ status: 'suspended' }).where(eq(pods.id, pod.id));
    expect(await createDdnsToken(deps, user, name)).toMatchObject({ ok: false, status: 403 });
    const b = await homePod(deps);
    await db.update(users).set({ bannedAt: now }).where(eq(users.id, b.user.id));
    expect(await createDdnsToken(deps, b.user, b.name)).toMatchObject({ ok: false, status: 403 });
  });

  it('Regenerate replaces the token: the old one answers badauth at once', async () => {
    const { deps } = mkDeps();
    const { user, name, token } = await homePod(deps);
    const again = await createDdnsToken(deps, user, name);
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.token).not.toBe(token);
    expect((await ddnsUpdate(deps, { token, sent: '8.8.4.20', caller: null })).code).toBe('badauth');
    expect((await ddnsUpdate(deps, { token: again.token, sent: '8.8.4.20', caller: null })).code).toBe('good');
  });

  it('Turn off deletes it; status reads off; the old token answers badauth', async () => {
    const { deps } = mkDeps();
    const { user, name, token, pod } = await homePod(deps);
    expect((await ddnsStatus(deps, pod.id)).enabled).toBe(true);
    expect(await deleteDdnsToken(deps, user, name)).toEqual({ ok: true });
    expect(await ddnsStatus(deps, pod.id)).toEqual({ enabled: false, createdAt: null, lastUsedAt: null });
    expect((await ddnsUpdate(deps, { token, sent: '8.8.4.20', caller: null })).code).toBe('badauth');
  });
});

describe('the token is removed when the pod stops being a single-A pod', () => {
  it('repointed to a CNAME or to two addresses by the owner', async () => {
    const { deps } = mkDeps();
    const a = await homePod(deps);
    expect(await updatePod(deps, a.user, a.name, { host: 'vercel', target: 'cname.vercel-dns.com' })).toMatchObject({ ok: true });
    expect(await tokenRow(a.pod.id)).toBeUndefined();
    expect((await ddnsUpdate(deps, { token: a.token, sent: '8.8.4.20', caller: null })).code).toBe('badauth');
    const b = await homePod(deps);
    expect(await updatePod(deps, b.user, b.name, { host: 'server', target: '8.8.4.10, 8.8.4.11' })).toMatchObject({ ok: true });
    expect(await tokenRow(b.pod.id)).toBeUndefined();
  });

  it('an owner edit that keeps one A record keeps the token', async () => {
    const { deps } = mkDeps();
    const a = await homePod(deps);
    expect(await updatePod(deps, a.user, a.name, { host: 'server', target: '8.8.4.30' })).toMatchObject({ ok: true });
    expect(await tokenRow(a.pod.id)).toBeDefined();
  });

  it('taken down by an admin, by Safe Browsing, released, deleted, or delegated to nameservers', async () => {
    const { deps } = mkDeps();
    const admin = { id: 1, login: 'boss' };
    const t1 = await homePod(deps);
    expect(await takedown(deps, admin, { podName: t1.name, note: 'Phishing page', ban: false })).toMatchObject({ ok: true });
    expect(await tokenRow(t1.pod.id)).toBeUndefined();
    const t2 = await homePod(deps);
    expect(await suspendForSafeBrowsing(deps, t2.pod, '8.8.4.10')).toBe(true);
    expect(await tokenRow(t2.pod.id)).toBeUndefined();
    const t3 = await homePod(deps);
    await releasePod(deps, await row(t3.name), 'dangling');
    expect(await tokenRow(t3.pod.id)).toBeUndefined();
    const t4 = await homePod(deps);
    expect(await deletePod(deps, t4.user, t4.name)).toMatchObject({ ok: true });
    expect(await tokenRow(t4.pod.id)).toBeUndefined();
    const t5 = await homePod(deps);
    const [req] = await db.insert(nsRequests).values({ podId: t5.pod.id, nameservers: ['ns1.example.com', 'ns2.example.com'], reason: 'Own DNS for my lab' }).returning();
    expect(await approveNsRequest(deps, admin, req.id, '')).toMatchObject({ ok: true });
    expect(await tokenRow(t5.pod.id)).toBeUndefined();
  });
});

describe('ddnsUpdate', () => {
  it('good: the A record changes in DNS, an audit row (actor ddns), retargeted_at set, token dates set', async () => {
    const { deps, dns } = mkDeps();
    now = new Date(START.getTime() + 1 * DAY);
    const { name, token, pod } = await homePod(deps);
    expect(pod.retargetedAt).toBeNull();
    now = new Date(now.getTime() + 10 * MIN);
    expect(await ddnsUpdate(deps, { token, sent: null, caller: '8.8.4.55' })).toEqual({ code: 'good', ip: '8.8.4.55' });
    expect(aOf(dns, name)).toEqual(['8.8.4.55']);
    const after = await row(name);
    expect(after.records).toEqual({ '@': { A: ['8.8.4.55'] } });
    expect(after.status).toBe('active');
    expect(after.retargetedAt?.toISOString()).toBe(now.toISOString());
    const [a] = await db.select().from(auditLog).where(and(eq(auditLog.podName, name), eq(auditLog.actor, 'ddns')));
    expect(a).toMatchObject({ action: 'update', userId: pod.userId, before: { host: 'server', records: { '@': { A: ['8.8.4.10'] } } } });
    const t = await tokenRow(pod.id);
    expect(t.lastUsedAt?.toISOString()).toBe(now.toISOString());
    expect(t.lastIpChangeAt?.toISOString()).toBe(now.toISOString());
  });

  it('keeps the pod’s other records (TXT and MX stay as they were)', async () => {
    const { deps, dns } = mkDeps();
    const u = await mkUser();
    const name = nm();
    await claimPod(deps, u, { name });
    await updatePod(deps, u, name, { host: 'server', target: '8.8.4.10', txt: [{ preset: 'custom', name: '_atproto', value: 'did=did:plc:abc' }] });
    const t = await createDdnsToken(deps, u, name);
    if (!t.ok) throw new Error(t.error);
    expect((await ddnsUpdate(deps, { token: t.token, sent: '8.8.4.66', caller: null })).code).toBe('good');
    expect((await row(name)).records).toEqual({ '@': { A: ['8.8.4.66'] }, _atproto: { TXT: ['did=did:plc:abc'] } });
    expect(dns.sets.find((s) => s.relativeName === `_atproto.${name}`)?.values).toEqual(['did=did:plc:abc']);
  });

  it('nochg: same address, no DNS call, no audit row, retargeted_at untouched; free of the 5-minute rule', async () => {
    const { deps, dns } = mkDeps();
    const { name, token, pod } = await homePod(deps);
    const calls = dns.calls.length;
    const audits = (await db.select().from(auditLog).where(eq(auditLog.podName, name))).length;
    for (let i = 0; i < 3; i++) expect(await ddnsUpdate(deps, { token, sent: '8.8.4.10', caller: null })).toEqual({ code: 'nochg', ip: '8.8.4.10' });
    expect(dns.calls.length).toBe(calls);
    expect((await db.select().from(auditLog).where(eq(auditLog.podName, name))).length).toBe(audits);
    expect((await row(name)).retargetedAt).toBeNull();
    expect((await tokenRow(pod.id)).lastIpChangeAt).toBeNull();
  });

  it('badauth: malformed or unknown token, another pod’s name, suspended pod, deleting pod, banned owner', async () => {
    const { deps } = mkDeps();
    const { name, token, pod, user } = await homePod(deps);
    const other = await homePod(deps);
    const answer = (t: string, podName?: string) => ddnsUpdate(deps, { token: t, podName, sent: '8.8.4.99', caller: null });
    expect(await answer('nope')).toEqual({ code: 'badauth' });
    expect(await answer(newDdnsToken())).toEqual({ code: 'badauth' });
    expect(await answer(token, other.name)).toEqual({ code: 'badauth' });
    expect(await answer(token, 'no-such-pod')).toEqual({ code: 'badauth' });
    expect((await answer(token, name.toUpperCase())).code).toBe('good');
    await db.update(pods).set({ status: 'deleting' }).where(eq(pods.id, pod.id));
    expect(await answer(token)).toEqual({ code: 'badauth' });
    await db.update(pods).set({ status: 'suspended' }).where(eq(pods.id, pod.id));
    expect(await answer(token)).toEqual({ code: 'badauth' });
    await db.update(users).set({ bannedAt: now }).where(eq(users.id, other.user.id));
    expect(await answer(other.token)).toEqual({ code: 'badauth' });
    expect(user.id).not.toBe(other.user.id);
  });

  it('badauth for a CNAME pod even if a token row were left behind', async () => {
    const { deps } = mkDeps();
    const { token, pod } = await homePod(deps);
    await db.update(pods).set({ host: 'vercel', records: { '@': { CNAME: 'cname.vercel-dns.com' } } }).where(eq(pods.id, pod.id));
    expect(await ddnsUpdate(deps, { token, sent: '8.8.4.99', caller: null })).toEqual({ code: 'badauth' });
  });

  it('badip: private, reserved, invalid and IPv6 addresses; an IPv6 caller without ip gets the IPv4-only answer', async () => {
    const { deps } = mkDeps();
    const { token, name } = await homePod(deps);
    for (const sent of ['192.168.1.10', '10.0.0.1', '127.0.0.1', '100.64.0.1', '0.0.0.0', '255.255.255.255', '1.2.3', 'abc', '2001:db8::1']) {
      expect((await ddnsUpdate(deps, { token, sent, caller: null })).code, sent).toBe('badip');
    }
    expect(await ddnsUpdate(deps, { token, sent: null, caller: '2001:db8::1' })).toMatchObject({ code: 'badip', detail: expect.stringContaining('IPv4 only') });
    expect((await ddnsUpdate(deps, { token, sent: null, caller: null })).code).toBe('badip');
    expect((await row(name)).records).toEqual({ '@': { A: ['8.8.4.10'] } });
  });

  it('a DynDNS2 myip with an IPv4 and an IPv6 address uses the IPv4 one; a mapped caller counts as IPv4', () => {
    expect(pickAddress('8.8.4.5,2001:db8::1', null)).toEqual({ ip: '8.8.4.5' });
    expect(pickAddress(null, '::ffff:8.8.4.6')).toEqual({ ip: '8.8.4.6' });
    expect(pickAddress('8.8.4.5,8.8.4.6', null)).toHaveProperty('refused');
  });

  it('Safe Browsing: a flagged address is refused like on a manual edit', async () => {
    const { deps } = mkDeps({ isUnsafeTarget: async (t) => t === '8.8.4.66' });
    const { token, name } = await homePod(deps);
    expect(await ddnsUpdate(deps, { token, sent: '8.8.4.66', caller: null })).toMatchObject({ code: 'badip', detail: expect.stringContaining('Safe Browsing') });
    expect((await row(name)).records).toEqual({ '@': { A: ['8.8.4.10'] } });
  });

  it('one address change per 5 minutes per token: the second answers abuse with Retry-After, nochg still answers', async () => {
    const { deps } = mkDeps();
    now = new Date(START.getTime() + 2 * DAY);
    const { token, name } = await homePod(deps);
    expect((await ddnsUpdate(deps, { token, sent: '8.8.4.21', caller: null })).code).toBe('good');
    now = new Date(now.getTime() + 2 * MIN);
    const r = await ddnsUpdate(deps, { token, sent: '8.8.4.22', caller: null });
    expect(r).toMatchObject({ code: 'abuse' });
    expect(r.retryAfter).toBe(180);
    expect((await ddnsUpdate(deps, { token, sent: '8.8.4.21', caller: null })).code).toBe('nochg');
    expect((await row(name)).records).toEqual({ '@': { A: ['8.8.4.21'] } });
    now = new Date(now.getTime() + 3 * MIN + 1000);
    expect((await ddnsUpdate(deps, { token, sent: '8.8.4.22', caller: null })).code).toBe('good');
  });

  it(`${DDNS_CALLS_PER_HOUR} calls per token per hour, then abuse (nochg counts too)`, async () => {
    const { deps } = mkDeps();
    now = new Date(START.getTime() + 3 * DAY);
    const { token } = await homePod(deps);
    for (let i = 0; i < DDNS_CALLS_PER_HOUR; i++) expect((await ddnsUpdate(deps, { token, sent: '8.8.4.10', caller: null })).code).toBe('nochg');
    expect(await ddnsUpdate(deps, { token, sent: '8.8.4.10', caller: null })).toMatchObject({ code: 'abuse' });
  });

  it('the hourly change limit is shared with manual edits', async () => {
    const { deps } = mkDeps();
    now = new Date(START.getTime() + 4 * DAY);
    const { user, name, token } = await homePod(deps);
    // claim + point = 2 changes; fill the rest of the hour with manual edits.
    for (let i = 0; i < LIMITS.changesPerHour - 2; i++) {
      expect(await updatePod(deps, user, name, { host: 'server', target: `8.8.4.${100 + i}` })).toMatchObject({ ok: true });
    }
    expect(await ddnsUpdate(deps, { token, sent: '8.8.4.200', caller: null })).toMatchObject({ code: 'abuse', detail: 'Too many changes in the last hour.' });
    // and a DDNS change counts toward the owner's own limit.
    now = new Date(now.getTime() + 61 * MIN);
    expect((await ddnsUpdate(deps, { token, sent: '8.8.4.200', caller: null })).code).toBe('good');
    const rows = await db.select().from(auditLog).where(and(eq(auditLog.podName, name), eq(auditLog.action, 'update'), eq(auditLog.actor, 'ddns')));
    expect(rows).toHaveLength(1);
  });

  it('a permanent DNS refusal answers dnserr and keeps the old address', async () => {
    const { deps, dns } = mkDeps();
    const { token, name } = await homePod(deps);
    dns.failAfterWrites(0, false);
    expect(await ddnsUpdate(deps, { token, sent: '8.8.4.88', caller: null })).toEqual({ code: 'dnserr' });
    expect((await row(name)).records).toEqual({ '@': { A: ['8.8.4.10'] } });
  });

  it('a retryable DNS failure still answers good: the record is saved and the sync applies it', async () => {
    const { deps, dns } = mkDeps();
    const { token, name } = await homePod(deps);
    dns.failNext(1);
    expect(await ddnsUpdate(deps, { token, sent: '8.8.4.89', caller: null })).toEqual({ code: 'good', ip: '8.8.4.89' });
    expect(await row(name)).toMatchObject({ status: 'pending', records: { '@': { A: ['8.8.4.89'] } } });
  });
});
