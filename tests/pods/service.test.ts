import { describe, it, expect, beforeAll, vi } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import { AzureDnsProvider } from '@/lib/dns/azure';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { DnsError, type DnsProvider } from '@/lib/dns/types';
import { auditLog, mxRequests, pods, reservedNames, users } from '@/db/schema';
import { approveMxRequest } from '@/lib/admin/mx-requests';
import type { Db } from '@/db/client';
import { LIMITS, checkName, claimPod, deletePod, updatePod, type Deps, type SessionUser } from '@/lib/pods/service';
import type { ClaimTarget, PodEdit, TxtEntry } from '@/lib/pods/records';

const NOW = new Date('2026-11-17T12:00:00Z');
const DAY = 86_400_000;
let db: Db;
let uid = 1000;
let seq = 0;
const nm = (p = 'pod') => `${p}${++seq}x`;

beforeAll(async () => {
  db = await createTestDb();
  await db.insert(reservedNames).values({ name: 'dbreserved', reason: 'test' });
});

async function mkUser(over: Partial<typeof users.$inferInsert> = {}): Promise<SessionUser> {
  const id = ++uid;
  const login = `user${id}`;
  await db.insert(users).values({ id, login, ghCreatedAt: new Date(NOW.getTime() - 400 * DAY), ...over });
  return { id, login };
}
const mkDeps = (over: Partial<Deps> = {}) => {
  const dns = new FakeDnsProvider();
  return { dns, deps: { db, dns, now: () => NOW, ...over } as Deps };
};
const target = { host: 'vercel' as const, target: 'cname.vercel-dns.com' };
const row = async (name: string) => (await db.select().from(pods).where(eq(pods.name, name)))[0];
const audits = (login: string, action?: string) =>
  db.select().from(auditLog).where(action ? and(eq(auditLog.actor, '@' + login), eq(auditLog.action, action)) : eq(auditLog.actor, '@' + login));
const TAKEDOWN = 'This pod was taken down. Contact abuse@podu.dev.';
const ADMIN = { id: 1, login: 'boss' };

/** Gives a pod MX records the only way a user can get them: a request, approved by an admin. */
async function giveMx(deps: Deps, name: string, mailServers: { priority: number; host: string }[]) {
  const p = await row(name);
  const [r] = await db.insert(mxRequests).values({ podId: p.id, mailServers, provider: 'Zoho Mail', reason: 'Team email for my project' }).returning();
  expect(await approveMxRequest(deps, ADMIN, r.id, '')).toMatchObject({ ok: true });
}
const MSG409 = "That name can't be used right now. Try another.";

/** A pod claimed (reserved) and then pointed at its target: what a claim with a target was before the reserved lifecycle. */
async function pointed(deps: Deps, u: SessionUser, input: { name: string } & ClaimTarget) {
  const { name, ...t } = input;
  const c = await claimPod(deps, u, { name });
  if (!c.ok) return c;
  return updatePod(deps, u, name, t);
}

describe('claimPod', () => {
  it('happy path: reserved, no DNS, audit row', async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const name = nm();
    const r = await claimPod(deps, u, { name });
    expect(r).toMatchObject({ ok: true, status: 'reserved', pod: { name } });
    const p = await row(name);
    expect(p.status).toBe('reserved');
    expect(p.dnsSyncedAt).toBeNull();
    expect(dns.calls).toEqual([]);
    expect(await audits(u.login, 'claim')).toHaveLength(1);
  });

  it('lower-cases and trims the name', async () => {
    const u = await mkUser();
    const { deps } = mkDeps();
    const name = nm();
    const r = await claimPod(deps, u, { name: `  ${name.toUpperCase()} ` });
    expect(r).toMatchObject({ ok: true, pod: { name } });
    expect(await row(name)).toBeDefined();
  });

  it('rejects an account 10 days old with 403 and the date', async () => {
    const u = await mkUser({ ghCreatedAt: new Date(NOW.getTime() - 10 * DAY) });
    const r = await claimPod(mkDeps().deps, u, { name: nm() });
    expect(r).toEqual({ ok: false, status: 403, error: 'Your GitHub or GitLab account needs to be 30 days old. You can claim from 2026-12-07.' });
  });

  it('rejects a banned user with 403', async () => {
    const u = await mkUser({ bannedAt: NOW });
    const r = await claimPod(mkDeps().deps, u, { name: nm() });
    expect(r).toEqual({ ok: false, status: 403, error: "Your account can't claim pods." });
  });

  // A limit of 5 keeps these under the hourly change limit; the default limit is covered in limits.test.ts.
  it('rejects the pod over the limit with 403', async () => {
    const u = await mkUser({ podLimit: 5, podLimitReason: 'test' });
    const { deps } = mkDeps();
    for (let i = 0; i < 5; i++) expect((await claimPod(deps, u, { name: nm() })).ok).toBe(true);
    const r = await claimPod(deps, u, { name: nm() });
    expect(r).toEqual({ ok: false, status: 403, error: "You've used all 5 pods. Delete one to claim another." });
  });

  it('two parallel claims of one name by different users: one ok, one 409', async () => {
    const [a, b] = [await mkUser(), await mkUser()];
    const { deps } = mkDeps();
    const name = nm();
    const rs = await Promise.all([claimPod(deps, a, { name }), claimPod(deps, b, { name })]);
    expect(rs.filter((r) => r.ok)).toHaveLength(1);
    const lost = rs.find((r) => !r.ok);
    expect(lost).toEqual({ ok: false, status: 409, error: `Taken. Try ${name}-dev or ${name}codes.` });
  });

  it('six parallel claims by one user with a limit of 5: exactly five succeed', async () => {
    const u = await mkUser({ podLimit: 5, podLimitReason: 'test' });
    const { deps } = mkDeps();
    const rs = await Promise.all(Array.from({ length: 6 }, () => claimPod(deps, u, { name: nm() })));
    expect(rs.filter((r) => r.ok)).toHaveLength(5);
    expect(rs.filter((r) => !r.ok && r.status === 403)).toHaveLength(1);
  });

  it('first pointing with a retryable DNS failure leaves the pod pending with dns_error (clock stopped)', async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const name = nm();
    await claimPod(deps, u, { name });
    dns.failNext(1);
    expect(await updatePod(deps, u, name, target)).toEqual({ ok: true, status: 'pending' });
    expect(await row(name)).toMatchObject({ status: 'pending', dnsError: 'Simulated DNS failure', reservedUntil: null, pointedAt: NOW });
  });

  it('pointing propagates errors that are not DnsError', async () => {
    const u = await mkUser();
    const dns = { applyPod: async () => { throw new TypeError('boom'); }, deletePod: async () => {}, listManaged: async () => [], applyShared: async () => {} } as DnsProvider;
    const name = nm();
    await claimPod({ db, dns, now: () => NOW }, u, { name });
    await expect(updatePod({ db, dns, now: () => NOW }, u, name, target)).rejects.toThrow('boom');
  });

  it('pointing at an unsafe target is refused with 400 and the pod stays reserved', async () => {
    const u = await mkUser();
    const { deps } = mkDeps({ isUnsafeTarget: async () => true });
    const name = nm();
    await claimPod(deps, u, { name });
    expect(await updatePod(deps, u, name, target)).toEqual({ ok: false, status: 400, error: "We can't point a pod at that address. It's flagged by Google Safe Browsing." });
    expect((await row(name)).status).toBe('reserved');
  });

  it('rejects an invalid name and a DB-reserved name with 400', async () => {
    const u = await mkUser();
    const { deps } = mkDeps();
    expect(await claimPod(deps, u, { name: 'admin' })).toMatchObject({ ok: false, status: 400 });
    expect(await claimPod(deps, u, { name: 'dbreserved' })).toMatchObject({ ok: false, status: 400 });
  });

  it('answers 403 with the request message for request-only names and creates nothing', async () => {
    const u = await mkUser();
    const { deps, dns } = mkDeps();
    expect(await claimPod(deps, u, { name: 'ai' })).toEqual({ ok: false, status: 403, error: 'Two-letter names are available on request. Ask for it on the claim page.' });
    expect(await claimPod(deps, u, { name: 'cloud' })).toEqual({ ok: false, status: 403, error: 'That name is available on request. Ask for it on the claim page.' });
    expect(await row('ai')).toBeUndefined();
    expect(dns.sets).toEqual([]);
  });
});

describe('rate limit', () => {
  const seed = (u: SessionUser, n: number, action: string, ageMs = 60_000) =>
    db.insert(auditLog).values(Array.from({ length: n }, () => ({ userId: u.id, actor: '@' + u.login, action, createdAt: new Date(NOW.getTime() - ageMs) })));

  it('429 on the 11th change within an hour, with a UTC time', async () => {
    const u = await mkUser();
    await seed(u, 10, 'update', 30 * 60_000);
    const r = await claimPod(mkDeps().deps, u, { name: nm() });
    expect(r).toEqual({ ok: false, status: 429, error: 'Too many changes in the last hour. Try again at 12:30 UTC.', retryAfter: 1800 });
  });

  it('ignores rows older than an hour and non-mutating rows', async () => {
    const u = await mkUser();
    await seed(u, 10, 'claim', 2 * 3_600_000);
    await seed(u, 10, 'claim_failed');
    expect((await claimPod(mkDeps().deps, u, { name: nm() })).ok).toBe(true);
  });

  it('counts by user id, so renaming the GitHub login does not reset the limit', async () => {
    const u = await mkUser();
    const { deps } = mkDeps();
    const name = nm();
    expect((await claimPod(deps, u, { name })).ok).toBe(true);
    for (let i = 1; i < LIMITS.changesPerHour; i++) expect((await updatePod(deps, u, name, target)).ok).toBe(true);
    const renamed = { id: u.id, login: u.login + '-renamed' };
    await db.update(users).set({ login: renamed.login }).where(eq(users.id, u.id));
    expect(await claimPod(deps, renamed, { name: nm() })).toMatchObject({ ok: false, status: 429 });
  });

  it('writes the user id and the display actor on every audit row', async () => {
    const u = await mkUser();
    const { deps } = mkDeps();
    const name = nm();
    await claimPod(deps, u, { name });
    await updatePod(deps, u, name, { host: 'netlify', target: 'x.netlify.app' });
    await deletePod(deps, u, name);
    const rows = await db.select().from(auditLog).where(eq(auditLog.userId, u.id));
    expect(rows.map((r) => r.action).sort()).toEqual(['claim', 'delete', 'update']);
    expect(rows.every((r) => r.actor === '@' + u.login)).toBe(true);
  });

  it("ignores other users' rows and failed validation attempts", async () => {
    const u = await mkUser();
    const other = await mkUser();
    await seed(other, 10, 'claim');
    const { deps } = mkDeps();
    for (let i = 0; i < 12; i++) await claimPod(deps, u, { name: 'admin' });
    expect(await audits(u.login)).toHaveLength(0);
    expect((await claimPod(deps, u, { name: nm() })).ok).toBe(true);
  });
});

describe('updatePod', () => {
  it('a successful edit clears broken_since, unresolved_since and inactive_warned_at (fresh start)', async () => {
    const u = await mkUser();
    const { deps } = mkDeps();
    const name = nm();
    await pointed(deps, u, { name, ...target });
    const old = new Date(NOW.getTime() - 30 * DAY);
    await db.update(pods).set({ status: 'broken', brokenSince: old, unresolvedSince: old, inactiveWarnedAt: old }).where(eq(pods.name, name));
    expect(await updatePod(deps, u, name, { host: 'netlify', target: 'x.netlify.app' })).toEqual({ ok: true, status: 'active' });
    expect(await row(name)).toMatchObject({ status: 'active', brokenSince: null, unresolvedSince: null, inactiveWarnedAt: null });
  });

  it('an edit left pending (retryable failure) clears the old target\'s scan dates too', async () => {
    // The sync later settles the pod with a plain settle(); stale dates would then make the scan release the NEW
    // target as dangling on its first failed check (scan.ts coalesces unresolved_since).
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const name = nm();
    await pointed(deps, u, { name, ...target });
    const old = new Date(NOW.getTime() - 30 * DAY);
    await db.update(pods).set({ status: 'broken', brokenSince: old, unresolvedSince: old, inactiveWarnedAt: old }).where(eq(pods.name, name));
    dns.failNext(1);
    expect(await updatePod(deps, u, name, { host: 'netlify', target: 'x.netlify.app' })).toEqual({ ok: true, status: 'pending' });
    expect(await row(name)).toMatchObject({ status: 'pending', brokenSince: null, unresolvedSince: null, inactiveWarnedAt: null });
  });

  it('an edit the provider refuses for good restores the old records and the old scan dates', async () => {
    const u = await mkUser();
    const name = nm();
    const { deps } = mkDeps();
    await pointed(deps, u, { name, ...target });
    const old = new Date(NOW.getTime() - 30 * DAY);
    await db.update(pods).set({ status: 'broken', brokenSince: old, unresolvedSince: old, inactiveWarnedAt: old }).where(eq(pods.name, name));
    const refusing = { applyPod: async () => { throw new DnsError('hard', false); }, listManaged: async () => [], deletePod: async () => {}, applyShared: async () => {} } as DnsProvider;
    expect(await updatePod({ ...deps, dns: refusing }, u, name, { host: 'netlify', target: 'x.netlify.app' })).toMatchObject({ ok: false, status: 409 });
    expect(await row(name)).toMatchObject({ status: 'pending', brokenSince: old, unresolvedSince: old, inactiveWarnedAt: old });
  });

  it('switching a pod with approved MX to a CNAME host says to remove the MX records first', async () => {
    const u = await mkUser();
    const { deps } = mkDeps();
    const name = nm();
    await pointed(deps, u, { name, host: 'server', target: '8.8.8.8' });
    await giveMx(deps, name, [{ priority: 10, host: 'mail.example.com' }]);
    expect(await updatePod(deps, u, name, target)).toEqual({
      ok: false,
      status: 400,
      error: 'Remove the MX records first: MX records can only sit next to A records, not a CNAME.',
    });
    expect((await row(name)).records['@'].MX).toHaveLength(1);
  });

  it("returns 404 for another user's pod and for a missing pod", async () => {
    const [a, b] = [await mkUser(), await mkUser()];
    const { deps } = mkDeps();
    const name = nm();
    await pointed(deps, a, { name, ...target });
    const expected = { ok: false, status: 404, error: 'Pod not found.' };
    expect(await updatePod(deps, b, name, target)).toEqual(expected);
    expect(await updatePod(deps, b, 'nosuchpod', target)).toEqual(expected);
  });

  it('applies the new CNAME and removes the old TXT set', async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const name = nm();
    await pointed(deps, u, { name, ...target, txt: [{ preset: 'atproto' as const, value: 'did=did:plc:abc' }] });
    expect(dns.sets.map((s) => s.type).sort()).toEqual(['CNAME', 'TXT']);
    const r = await updatePod(deps, u, name.toUpperCase(), { host: 'netlify', target: 'x.netlify.app' });
    expect(r).toEqual({ ok: true, status: 'active' });
    expect(dns.sets).toMatchObject([{ relativeName: name, type: 'CNAME', values: ['x.netlify.app'] }]);
    const p = await row(name);
    expect(p.host).toBe('netlify');
    expect(p.records).toEqual({ '@': { CNAME: 'x.netlify.app' } });
    const [a] = (await audits(u.login, 'update')).sort((x, y) => y.id - x.id);
    expect(a.before).toEqual({ host: 'vercel', records: { '@': { CNAME: 'cname.vercel-dns.com' }, _atproto: { TXT: ['did=did:plc:abc'] } } });
    expect(a.after).toEqual({ host: 'netlify', records: { '@': { CNAME: 'x.netlify.app' } } });
  });

  it('stores the host the target shows, not the one the client sent: A stays server, an unknown CNAME is other', async () => {
    const u = await mkUser();
    const { deps } = mkDeps();
    const name = nm();
    await pointed(deps, u, { name, host: 'vercel', target: 'Alice.GitHub.io.' });
    expect((await row(name)).host).toBe('ghpages');
    expect(await updatePod(deps, u, name, { host: 'netlify', target: 'www.example.com' })).toEqual({ ok: true, status: 'active' });
    expect(await row(name)).toMatchObject({ host: 'other', records: { '@': { CNAME: 'www.example.com' } } });
    const [a] = (await audits(u.login, 'update')).sort((x, y) => y.id - x.id);
    expect(a.before).toMatchObject({ host: 'ghpages' });
    expect(a.after).toMatchObject({ host: 'other' });
    expect(await updatePod(deps, u, name, { host: 'other', target: '8.8.8.8' })).toMatchObject({ ok: false, status: 400 });
    expect(await updatePod(deps, u, name, { host: 'server', target: '8.8.8.8' })).toEqual({ ok: true, status: 'active' });
    expect((await row(name)).host).toBe('server');
  });

  it('keeps the stored host when the target is unchanged (an old card id on a TXT-only save), relabels on a new target', async () => {
    const u = await mkUser();
    const { deps } = mkDeps();
    const name = nm();
    await pointed(deps, u, { name, host: 'other', target: 'my.example.com' });
    await db.update(pods).set({ host: 'vercel' }).where(eq(pods.name, name));
    expect(await updatePod(deps, u, name, { host: 'vercel', target: 'my.example.com' })).toEqual({ ok: true, status: 'active' });
    expect((await row(name)).host).toBe('vercel');
    const [same] = (await audits(u.login, 'update')).sort((x, y) => y.id - x.id);
    expect(same.after).toMatchObject({ host: 'vercel' });
    expect(await updatePod(deps, u, name, { host: 'vercel', target: 'other.example.com' })).toEqual({ ok: true, status: 'active' });
    expect((await row(name)).host).toBe('other');
  });

  it('refuses a suspended pod with 403', async () => {
    const u = await mkUser();
    const { deps } = mkDeps();
    const name = nm();
    await pointed(deps, u, { name, ...target });
    await db.update(pods).set({ status: 'suspended' }).where(eq(pods.name, name));
    expect(await updatePod(deps, u, name, target)).toEqual({ ok: false, status: 403, error: TAKEDOWN });
  });

  it('refuses a deleting pod with 409', async () => {
    const u = await mkUser();
    const { deps } = mkDeps();
    const name = nm();
    await pointed(deps, u, { name, ...target });
    await db.update(pods).set({ status: 'deleting' }).where(eq(pods.name, name));
    expect(await updatePod(deps, u, name, target)).toEqual({ ok: false, status: 409, error: 'This pod is being deleted.' });
  });

  it('refuses a banned user with 403 after the ownership check', async () => {
    const u = await mkUser();
    const { deps } = mkDeps();
    const name = nm();
    await pointed(deps, u, { name, ...target });
    await db.update(users).set({ bannedAt: NOW }).where(eq(users.id, u.id));
    expect(await updatePod(deps, u, name, target)).toEqual({ ok: false, status: 403, error: "Your account can't change pods." });
    expect(await deletePod(deps, u, name)).toEqual({ ok: false, status: 403, error: "Your account can't change pods." });
    expect(await updatePod(deps, await mkUser(), name, target)).toMatchObject({ status: 404 });
  });

  it('429 on the 11th change within an hour', async () => {
    const u = await mkUser();
    const { deps } = mkDeps();
    const name = nm();
    await pointed(deps, u, { name, ...target });
    await db.insert(auditLog).values(Array.from({ length: 9 }, () => ({ userId: u.id, actor: '@' + u.login, action: 'update', createdAt: new Date(NOW.getTime() - 60_000) })));
    expect(await updatePod(deps, u, name, target)).toMatchObject({ ok: false, status: 429 });
  });

  it('30 parallel updates of one pod: exactly 10 succeed, 20 are 429, at most 10 DNS applies', async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const name = nm();
    await db.insert(pods).values({ name, userId: u.id, host: 'vercel', records: { '@': { CNAME: 'a.vercel.app' } }, status: 'active' });
    const rs = await Promise.all(Array.from({ length: 30 }, () => updatePod(deps, u, name, target)));
    expect(rs.filter((r) => r.ok)).toHaveLength(10);
    expect(rs.filter((r) => !r.ok && r.status === 429)).toHaveLength(20);
    expect(dns.calls.filter((c) => c.startsWith('applyPod'))).toHaveLength(10);
  });

  it('a takedown during the DNS call wins: stays suspended, 403, written records removed', async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const name = nm();
    await pointed(deps, u, { name, ...target });
    const orig = dns.applyPod.bind(dns);
    dns.applyPod = async (id, n, sets) => {
      await db.update(pods).set({ status: 'suspended' }).where(eq(pods.id, id));
      await orig(id, n, sets);
    };
    const r = await updatePod(deps, u, name, { host: 'netlify', target: 'x.netlify.app' });
    expect(r).toEqual({ ok: false, status: 403, error: TAKEDOWN });
    expect((await row(name)).status).toBe('suspended');
    expect(dns.sets).toEqual([]);
  });

  it('retryable DNS failure saves the records, pending, with dns_error', async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const name = nm();
    await pointed(deps, u, { name, ...target });
    dns.failNext(1);
    expect(await updatePod(deps, u, name, { host: 'render', target: 'x.onrender.com' })).toEqual({ ok: true, status: 'pending' });
    const p = await row(name);
    expect(p).toMatchObject({ status: 'pending', host: 'render', dnsError: 'Simulated DNS failure' });
    expect(p.records).toEqual({ '@': { CNAME: 'x.onrender.com' } });
  });

  it('non-retryable DNS failure restores the previous records as pending (cron re-applies), audits update_failed, 409', async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const name = nm();
    await pointed(deps, u, { name, ...target });
    dns.untagged.push({ relativeName: `_atproto.${name}`, type: 'TXT' });
    const r = await updatePod(deps, u, name, { host: 'netlify', target: 'x.netlify.app', txt: [{ preset: 'atproto', value: 'did=did:plc:v' }] });
    expect(r).toEqual({ ok: false, status: 409, error: MSG409 });
    const p = await row(name);
    expect(p).toMatchObject({ status: 'pending', host: 'vercel', dnsError: 'Name is held by a record Podu does not manage' });
    expect(p.records).toEqual({ '@': { CNAME: 'cname.vercel-dns.com' } });
    expect(await audits(u.login, 'update_failed')).toHaveLength(1);
  });

  it('rejects an unsafe target with 400', async () => {
    const u = await mkUser();
    const { deps } = mkDeps();
    const name = nm();
    await pointed(deps, u, { name, ...target });
    const r = await updatePod({ ...deps, isUnsafeTarget: async () => true }, u, name, target);
    expect(r).toMatchObject({ ok: false, status: 400 });
  });
});

const IPV4_ONLY = 'Podu supports IPv4 only. Use an A record (IPv4) or a CNAME.';
const server2 = { host: 'server' as const, target: '8.8.8.8, 1.1.1.1' };
const mx10 = { priority: 10, host: 'mail.example.com' };
const MX_ON_REQUEST = 'Email (MX) records are added on request. Ask from My Pods.';

describe('DNS record policy ', () => {
  it('first pointing: an IPv6 target is refused with 400 and the IPv4-only message, nothing written', async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const name = nm();
    expect(await pointed(deps, u, { name, host: 'server', target: '2606:4700::1111' })).toEqual({ ok: false, status: 400, error: IPV4_ONLY });
    expect(await row(name)).toMatchObject({ status: 'reserved', records: {} });
    expect(dns.sets).toEqual([]);
  });

  it('first pointing: two A addresses go to the DB and DNS', async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const name = nm();
    const r = await pointed(deps, u, { name, ...server2 });
    expect(r).toMatchObject({ ok: true, status: 'active' });
    const p = await row(name);
    expect(p.records).toEqual({ '@': { A: ['8.8.8.8', '1.1.1.1'] } });
    expect(dns.sets).toEqual([{ relativeName: name, type: 'A', values: ['8.8.8.8', '1.1.1.1'], podId: p.id }]);
  });

  it('first pointing: MX entries are refused with 400 pointing to the request, on any host; nothing written', async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    for (const t of [server2, target]) {
      const name = nm();
      expect(await pointed(deps, u, { name, ...t, mx: [mx10] })).toEqual({ ok: false, status: 400, error: MX_ON_REQUEST });
      expect(await row(name)).toMatchObject({ status: 'reserved', records: {} });
    }
    expect(dns.sets).toEqual([]);
    expect(await audits(u.login, 'update')).toHaveLength(0);
  });

  it('first pointing: an empty mx list is the same as none', async () => {
    const u = await mkUser();
    const name = nm();
    expect(await pointed(mkDeps().deps, u, { name, ...server2, mx: [] })).toMatchObject({ ok: true, status: 'active' });
    expect((await row(name)).records).toEqual({ '@': { A: ['8.8.8.8', '1.1.1.1'] } });
  });

  it('Safe Browsing checks every A address', async () => {
    const u = await mkUser();
    const seen: string[] = [];
    const { deps } = mkDeps({ isUnsafeTarget: async (t) => { seen.push(t); return t === '1.1.1.1'; } });
    const r = await pointed(deps, u, { name: nm(), ...server2 });
    expect(r).toEqual({ ok: false, status: 400, error: "We can't point a pod at that address. It's flagged by Google Safe Browsing." });
    expect(seen).toEqual(['8.8.8.8', '1.1.1.1']);
  });

  it('Safe Browsing gets the canonical CNAME target', async () => {
    const u = await mkUser();
    const seen: string[] = [];
    const { deps } = mkDeps({ isUnsafeTarget: async (t) => { seen.push(t); return false; } });
    await pointed(deps, u, { name: nm(), host: 'vercel', target: ' Cname.Vercel-DNS.com. ' });
    expect(seen).toEqual(['cname.vercel-dns.com']);
  });

  it('update: MX entries are refused with 400 pointing to the request; nothing changes', async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const name = nm();
    await pointed(deps, u, { name, host: 'server', target: '8.8.8.8' });
    expect(await updatePod(deps, u, name, { host: 'server', target: '8.8.8.8', mx: [mx10] })).toEqual({ ok: false, status: 400, error: MX_ON_REQUEST });
    expect((await row(name)).records).toEqual({ '@': { A: ['8.8.8.8'] } });
    expect(dns.sets.map((x) => x.type)).toEqual(['A']);
    expect(await audits(u.login, 'update')).toHaveLength(1); // the first pointing only
  });

  it('update: an omitted mx keeps the approved MX records; an empty list removes them without approval, audited', async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const name = nm();
    await pointed(deps, u, { name, host: 'server', target: '8.8.8.8' });
    await giveMx(deps, name, [mx10]);
    expect(await updatePod(deps, u, name, { host: 'server', target: '1.1.1.1' })).toEqual({ ok: true, status: 'active' });
    expect((await row(name)).records).toEqual({ '@': { A: ['1.1.1.1'], MX: [mx10] } });
    expect(dns.sets.map((x) => `${x.type} ${x.values.join(',')}`)).toEqual(['A 1.1.1.1', 'MX 10 mail.example.com']);

    expect(await updatePod(deps, u, name, { host: 'server', target: '1.1.1.1', mx: [] })).toEqual({ ok: true, status: 'active' });
    expect((await row(name)).records).toEqual({ '@': { A: ['1.1.1.1'] } });
    expect(dns.sets.map((x) => x.type)).toEqual(['A']);
    const [last] = (await audits(u.login, 'update')).sort((a, b) => b.id - a.id);
    expect(last.before).toEqual({ host: 'server', records: { '@': { A: ['1.1.1.1'], MX: [mx10] } } });
    expect(last.after).toEqual({ host: 'server', records: { '@': { A: ['1.1.1.1'] } } });
  });

  it('update: email-auth records stay while MX stays; removing MX removes SPF, _dmarc and DKIM in the same write', async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const name = nm();
    expect(await pointed(deps, u, { name, host: 'server', target: '8.8.8.8', txt: [{ preset: 'search-console', value: 'google-site-verification=abc' }] })).toMatchObject({ ok: true });
    await giveMx(deps, name, [mx10]);
    const txt: TxtEntry[] = [
      { preset: 'search-console', value: 'google-site-verification=abc' },
      { preset: 'spf', value: 'v=spf1 include:zoho.com ~all' },
      { preset: 'dmarc', value: 'v=DMARC1; p=none' },
      { preset: 'dkim', selector: 'mail', value: 'v=DKIM1; k=rsa; p=' + 'A'.repeat(600) },
    ];
    const dkimCname = [{ selector: 'selector1' as const, target: 'tok1.dkim.amazonses.com' }];
    expect(await updatePod(deps, u, name, { host: 'server', target: '8.8.8.8', txt, dkimCname })).toEqual({ ok: true, status: 'active' });
    const names = () => dns.sets.map((x) => `${x.type} ${x.relativeName}`).sort();
    expect(names()).toEqual([`A ${name}`, `CNAME selector1._domainkey.${name}`, `MX ${name}`, `TXT ${name}`, `TXT _dmarc.${name}`, `TXT mail._domainkey.${name}`].sort());

    expect(await updatePod(deps, u, name, { host: 'server', target: '8.8.8.8', txt, dkimCname, mx: [] })).toEqual({ ok: true, status: 'active' });
    expect((await row(name)).records).toEqual({ '@': { A: ['8.8.8.8'], TXT: ['google-site-verification=abc'] } });
    expect(names()).toEqual([`A ${name}`, `TXT ${name}`]);
    expect(dns.sets.find((x) => x.type === 'TXT')?.values).toEqual(['google-site-verification=abc']);
  });

  it('first pointing: SPF, _dmarc or DKIM are refused (a new pod has no MX); TXT on the name of an A pod is fine', async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const NEEDS_MX = 'SPF, DMARC and DKIM records need approved email (MX) records on this pod.';
    for (const extra of [
      { txt: [{ preset: 'spf', value: 'v=spf1 -all' }] },
      { txt: [{ preset: 'dmarc', value: 'v=DMARC1; p=none' }] },
      { txt: [{ preset: 'dkim', selector: 's1', value: 'p=abc' }] },
      { dkimCname: [{ selector: 's1', target: 'a.example.com' }] },
    ] satisfies Partial<PodEdit>[]) expect(await pointed(deps, u, { name: nm(), host: 'server', target: '8.8.8.8', ...extra })).toEqual({ ok: false, status: 400, error: NEEDS_MX });
    expect(dns.sets).toEqual([]);
    const name = nm();
    expect(await pointed(deps, u, { name, host: 'server', target: '8.8.8.8', txt: [{ preset: 'at-other', value: 'x'.repeat(2048) }] })).toMatchObject({ ok: true });
    expect((await row(name)).records['@'].TXT).toEqual(['x'.repeat(2048)]);
  });

  it('update: a pod with TXT on its name cannot move to a CNAME host until those are removed', async () => {
    const u = await mkUser();
    const { deps } = mkDeps();
    const name = nm();
    const txt: TxtEntry[] = [{ preset: 'replit', value: 'replit-verify=x' }];
    await pointed(deps, u, { name, host: 'server', target: '8.8.8.8', txt });
    expect(await updatePod(deps, u, name, { ...target, txt })).toEqual({
      ok: false,
      status: 400,
      error: "Remove the TXT records on the pod name first: TXT on the pod name needs A records; a CNAME can't have other records beside it.",
    });
    expect((await row(name)).records).toEqual({ '@': { A: ['8.8.8.8'], TXT: ['replit-verify=x'] } });
    expect(await updatePod(deps, u, name, { ...target, txt: [] })).toEqual({ ok: true, status: 'active' });
  });

  it('update: removing MX and moving to a CNAME host in one edit is allowed', async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const name = nm();
    await pointed(deps, u, { name, host: 'server', target: '8.8.8.8' });
    await giveMx(deps, name, [mx10]);
    expect(await updatePod(deps, u, name, { ...target, mx: [] })).toEqual({ ok: true, status: 'active' });
    expect((await row(name)).records).toEqual({ '@': { CNAME: 'cname.vercel-dns.com' } });
    expect(dns.sets.map((x) => x.type)).toEqual(['CNAME']);
  });

  it('update: an MX approval that lands during an edit is not undone by it (409, approved records kept)', async () => {
    const u = await mkUser();
    const name = nm();
    const { dns, deps } = mkDeps({
      // Runs between the edit's read of the pod and its write: the approval wins the race.
      isUnsafeTarget: async () => {
        await giveMx(deps, name, [mx10]);
        return false;
      },
    });
    await pointed({ ...deps, isUnsafeTarget: undefined }, u, { name, host: 'server', target: '8.8.8.8' });
    expect(await updatePod(deps, u, name, { host: 'server', target: '1.1.1.1' })).toEqual({
      ok: false,
      status: 409,
      error: 'Your email (MX) records changed while you were editing. Reload and try again.',
    });
    expect((await row(name)).records).toEqual({ '@': { A: ['8.8.8.8'], MX: [mx10] } });
    expect(dns.sets.map((x) => x.type)).toEqual(['A', 'MX']);
  });

  it('update: an IPv6 target or three addresses are refused with 400 and change nothing', async () => {
    const u = await mkUser();
    const { deps } = mkDeps();
    const name = nm();
    await pointed(deps, u, { name, host: 'server', target: '8.8.8.8' });
    expect(await updatePod(deps, u, name, { host: 'server', target: '2606:4700::1111' })).toEqual({ ok: false, status: 400, error: IPV4_ONLY });
    expect(await updatePod(deps, u, name, { host: 'server', target: '8.8.8.8, 1.1.1.1, 9.9.9.9' })).toEqual({ ok: false, status: 400, error: 'Use 1 or 2 IPv4 addresses.' });
    expect((await row(name)).records).toEqual({ '@': { A: ['8.8.8.8'] } });
  });
});

describe('races and ordering', () => {
  it('a takedown between the ownership read and the locked write returns 403 promptly (no deadlock)', async () => {
    const u = await mkUser();
    const name = nm();
    const { deps } = mkDeps();
    await pointed(deps, u, { name, ...target });
    const racing = { ...deps, isUnsafeTarget: async () => { await db.update(pods).set({ status: 'suspended' }).where(eq(pods.name, name)); return false; } };
    expect(await updatePod(racing, u, name, target)).toEqual({ ok: false, status: 403, error: TAKEDOWN });
  }, 5000);

  it('a switch to deleting in the same window returns 409', async () => {
    const u = await mkUser();
    const name = nm();
    const { deps } = mkDeps();
    await pointed(deps, u, { name, ...target });
    const racing = { ...deps, isUnsafeTarget: async () => { await db.update(pods).set({ status: 'deleting' }).where(eq(pods.name, name)); return false; } };
    expect(await updatePod(racing, u, name, target)).toEqual({ ok: false, status: 409, error: 'This pod is being deleted.' });
  }, 5000);

  it('a takedown during the first pointing removes the DNS records it wrote', async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const name = nm();
    const orig = dns.applyPod.bind(dns);
    dns.applyPod = async (id, n, sets) => {
      await db.update(pods).set({ status: 'suspended' }).where(eq(pods.id, id));
      await orig(id, n, sets);
    };
    const r = await pointed(deps, u, { name, ...target });
    expect(r).toEqual({ ok: false, status: 403, error: TAKEDOWN });
    expect((await row(name)).status).toBe('suspended');
    expect(dns.sets).toEqual([]);
  });

  it('an already rate-limited user gets 429 before the safety check runs', async () => {
    const u = await mkUser();
    const name = nm();
    const { deps } = mkDeps();
    await pointed(deps, u, { name, ...target });
    await db.insert(auditLog).values(Array.from({ length: 10 }, () => ({ userId: u.id, actor: '@' + u.login, action: 'update', createdAt: new Date(NOW.getTime() - 60_000) })));
    let called = 0;
    const d = { ...deps, isUnsafeTarget: async () => { called++; return false; } };
    expect(await claimPod(d, u, { name: nm() })).toMatchObject({ status: 429 });
    expect(await updatePod(d, u, name, target)).toMatchObject({ status: 429 });
    expect(await deletePod(d, u, name)).toMatchObject({ status: 429 });
    expect(called).toBe(0);
  });

  it('a delete that loses to a takedown writes a delete_failed audit row', async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const name = nm();
    await pointed(deps, u, { name, ...target });
    const orig = dns.deletePod.bind(dns);
    dns.deletePod = async (id) => {
      await db.update(pods).set({ status: 'suspended' }).where(eq(pods.id, id));
      await orig(id);
    };
    expect(await deletePod(deps, u, name)).toEqual({ ok: false, status: 403, error: TAKEDOWN });
    expect((await row(name)).status).toBe('suspended');
    expect(await audits(u.login, 'delete_failed')).toHaveLength(1);
  });
});

describe('DNS failure seams', () => {
  const vercelTxt = { ...target, txt: [{ preset: 'atproto' as const, value: 'did=did:plc:abc' }] };

  it('a takedown landing during a first pointing that then fails non-retryably keeps the suspended row', async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const name = nm();
    dns.applyPod = async (id) => {
      await db.update(pods).set({ status: 'suspended' }).where(eq(pods.id, id));
      throw new DnsError('Azure DNS PUT failed with status 400', false);
    };
    const r = await pointed(deps, u, { name, ...vercelTxt });
    expect(r).toEqual({ ok: false, status: 403, error: TAKEDOWN });
    expect((await row(name))?.status).toBe('suspended');
  });

  it('a delete-in-progress landing during a failed first pointing returns 409 and keeps the row', async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const name = nm();
    dns.applyPod = async (id) => {
      await db.update(pods).set({ status: 'deleting' }).where(eq(pods.id, id));
      throw new DnsError('Azure DNS PUT failed with status 400', false);
    };
    expect(await pointed(deps, u, { name, ...vercelTxt })).toEqual({ ok: false, status: 409, error: 'This pod is being deleted.' });
    expect((await row(name))?.status).toBe('deleting');
  });

  it('a partial first pointing (CNAME written, TXT refused) leaves the pod reserved for its owner; the sync re-applies its records', async () => {
    const [u, u2] = [await mkUser(), await mkUser()];
    const { dns, deps } = mkDeps();
    const name = nm();
    dns.failAfterWrites(1);
    expect(await pointed(deps, u, { name, ...vercelTxt })).toEqual({ ok: false, status: 409, error: MSG409 });
    expect(await row(name)).toMatchObject({ status: 'reserved', records: {}, dnsError: 'Simulated partial DNS failure', userId: u.id });
    expect(await claimPod(deps, u2, { name })).toMatchObject({ ok: false, status: 409 });
    expect(await audits(u.login, 'update_failed')).toHaveLength(1);
  });

  it('a partial failed update keeps the old records but marks the pod pending with dns_error', async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const name = nm();
    await pointed(deps, u, { name, ...target });
    dns.failAfterWrites(1);
    const r = await updatePod(deps, u, name, { host: 'server', target: '8.8.8.8' });
    expect(r).toEqual({ ok: false, status: 409, error: MSG409 });
    const p = await row(name);
    expect(p).toMatchObject({ status: 'pending', host: 'vercel', dnsError: 'Simulated partial DNS failure' });
    expect(p.records).toEqual({ '@': { CNAME: 'cname.vercel-dns.com' } });
    expect(await audits(u.login, 'update_failed')).toHaveLength(1);
  });

  it('a takedown landing during a failed update is not overwritten', async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const name = nm();
    await pointed(deps, u, { name, ...target });
    dns.applyPod = async (id) => {
      await db.update(pods).set({ status: 'suspended' }).where(eq(pods.id, id));
      throw new DnsError('Azure DNS PUT failed with status 400', false);
    };
    expect(await updatePod(deps, u, name, { host: 'server', target: '8.8.8.8' })).toEqual({ ok: false, status: 403, error: TAKEDOWN });
    expect((await row(name)).status).toBe('suspended');
    expect(dns.sets).toEqual([]);
  });
});

describe('Azure dry run', () => {
  it('a first pointing under DNS_DRY_RUN stays pending with the dry-run note, never active', async () => {
    const u = await mkUser();
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const fakeFetch = (async (url: RequestInfo | URL) =>
      String(url).startsWith('https://login.microsoftonline.com/')
        ? Response.json({ access_token: 't', expires_in: 3600 })
        : Response.json({ value: [] })) as typeof fetch;
    const dns = new AzureDnsProvider({ tenantId: 't', clientId: 'c', clientSecret: 's', subscriptionId: 'x', resourceGroup: 'r', zone: 'podu.dev', dryRun: true }, fakeFetch);
    const name = nm();
    expect(await pointed({ db, dns, now: () => NOW }, u, { name, ...target })).toMatchObject({ ok: true, status: 'pending' });
    expect(await row(name)).toMatchObject({ status: 'pending', dnsError: 'DNS dry run: not applied' });
    info.mockRestore();
  });
});

describe('deletePod', () => {
  it("removes the row and the pod's DNS sets", async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const name = nm();
    await pointed(deps, u, { name, ...target });
    expect(await deletePod(deps, u, name.toUpperCase())).toEqual({ ok: true, status: 'deleted' });
    expect(await row(name)).toBeUndefined();
    expect(dns.sets).toEqual([]);
    expect(await audits(u.login, 'delete')).toHaveLength(1);
  });

  it('marks the pod deleting and keeps the row when DNS fails (any DnsError)', async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const name = nm();
    await pointed(deps, u, { name, ...target });
    dns.failNext(1);
    expect(await deletePod(deps, u, name)).toEqual({ ok: true, status: 'deleting' });
    expect(await row(name)).toMatchObject({ status: 'deleting', dnsError: 'Simulated DNS failure' });
    const dns2 = { applyPod: async () => {}, listManaged: async () => [], deletePod: async () => { throw new DnsError('hard', false); }, applyShared: async () => {} } as DnsProvider;
    expect(await deletePod({ db, dns: dns2, now: () => NOW }, u, name)).toEqual({ ok: true, status: 'deleting' });
    expect((await row(name)).dnsError).toBe('hard');
  });

  it('refuses the owner of a suspended pod with 403 and keeps the row; the name stays taken', async () => {
    const [u, other] = [await mkUser(), await mkUser()];
    const { deps } = mkDeps();
    const name = nm();
    await pointed(deps, u, { name, ...target });
    await db.update(pods).set({ status: 'suspended' }).where(eq(pods.name, name));
    expect(await deletePod(deps, u, name)).toEqual({ ok: false, status: 403, error: TAKEDOWN });
    expect(await row(name)).toBeDefined();
    expect(await claimPod(deps, other, { name })).toMatchObject({ ok: false, status: 409 });
    expect(await checkName(deps, name)).toMatchObject({ status: 'taken' });
  });

  it('returns 404 for another user or a missing pod', async () => {
    const [a, b] = [await mkUser(), await mkUser()];
    const { deps } = mkDeps();
    const name = nm();
    await pointed(deps, a, { name, ...target });
    expect(await deletePod(deps, b, name)).toMatchObject({ ok: false, status: 404 });
    expect(await deletePod(deps, b, 'nosuchpod')).toMatchObject({ ok: false, status: 404 });
    expect(await row(name)).toBeDefined();
  });

  it('propagates errors that are not DnsError', async () => {
    const u = await mkUser();
    const { deps } = mkDeps();
    const name = nm();
    await pointed(deps, u, { name, ...target });
    const dns = { applyPod: async () => {}, listManaged: async () => [], deletePod: async () => { throw new TypeError('boom'); }, applyShared: async () => {} } as DnsProvider;
    await expect(deletePod({ db, dns, now: () => NOW }, u, name)).rejects.toThrow('boom');
  });
});

describe('reserved list cache', () => {
  it('reads owner overrides once per 60 s per db and reloads after', async () => {
    const own = await createTestDb();
    let t = NOW.getTime();
    const deps = { db: own, dns: new FakeDnsProvider(), now: () => new Date(t) } as Deps;
    expect((await checkName(deps, 'zzcachetest')).status).toBe('free');
    await own.insert(reservedNames).values({ name: 'zzcachetest', reason: 'platform' });
    expect((await checkName(deps, 'zzcachetest')).status).toBe('free');
    t += 61_000;
    expect((await checkName(deps, 'zzcachetest')).status).toBe('reserved');
    await own.insert(reservedNames).values({ name: 'zzcachetwo', reason: 'platform' });
    expect((await checkName({ ...deps, reservedCacheMs: 0 }, 'zzcachetwo')).status).toBe('reserved');
  });
  it('an allow row lifts a code-list block; technical names stay blocked', async () => {
    const own = await createTestDb();
    await own.insert(reservedNames).values([
      { name: 'github', action: 'allow', reason: 'owner ok' },
      { name: 'wpad', action: 'allow', reason: 'owner ok' },
    ]);
    const deps = { db: own, dns: new FakeDnsProvider(), now: () => NOW } as Deps;
    expect((await checkName(deps, 'github')).status).toBe('free');
    expect((await checkName(deps, 'wpad')).status).toBe('reserved');
    expect((await checkName(deps, 'paypal')).status).toBe('reserved');
  });
  it('makes no database read for a blocked name while the overrides cache is fresh', async () => {
    let selects = 0;
    const counted = new Proxy(await createTestDb(), { get: (t, k, r) => (k === 'select' && selects++, Reflect.get(t, k, r)) }) as Db;
    const deps = { db: counted, dns: new FakeDnsProvider(), now: () => NOW } as Deps;
    await checkName(deps, 'g00gle');
    const warm = selects;
    expect(warm).toBe(1); // the overrides read
    await checkName(deps, 'paypal');
    await checkName(deps, 'admin');
    expect(selects).toBe(warm);
    // Request-only names read pods once (taken wins over request), but never the overrides again.
    await checkName(deps, 'ai');
    await checkName(deps, 'cloud');
    expect(selects).toBe(warm + 2);
  });
});

describe('checkName', () => {
  it('reports free, taken, reserved and invalid', async () => {
    const u = await mkUser();
    const { deps } = mkDeps();
    const name = nm();
    expect(await checkName(deps, name)).toEqual({ status: 'free' });
    await pointed(deps, u, { name, ...target });
    expect(await checkName(deps, name.toUpperCase())).toMatchObject({ status: 'taken' });
    expect(await checkName(deps, 'admin')).toMatchObject({ status: 'reserved' });
    expect(await checkName(deps, 'paypal-pay')).toMatchObject({ status: 'reserved' });
    expect(await checkName(deps, 'dbreserved')).toMatchObject({ status: 'reserved' });
    expect(await checkName(deps, '-bad-')).toMatchObject({ status: 'invalid' });
    expect(await checkName(deps, 'g00gle')).toMatchObject({ status: 'reserved' });
    expect(await checkName(deps, 'xn--pple-43d')).toMatchObject({ status: 'reserved' });
  });
  it('reports request for two-letter and generic names', async () => {
    const { deps } = mkDeps();
    expect(await checkName(deps, 'ai')).toEqual({ status: 'request', message: 'Two-letter names are available on request. Ask for it on the claim page.' });
    expect(await checkName(deps, 'cloud')).toEqual({ status: 'request', message: 'That name is available on request. Ask for it on the claim page.' });
  });
  it("reports taken before request when a request-only name already has a pod", async () => {
    const u = await mkUser();
    const { deps } = mkDeps();
    await db.insert(pods).values({ name: 'qz', userId: u.id, host: 'vercel', records: { '@': { CNAME: 'cname.vercel-dns.com' } }, status: 'active' });
    await db.insert(pods).values({ name: 'blog', userId: u.id, host: 'vercel', records: { '@': { CNAME: 'cname.vercel-dns.com' } }, status: 'active' });
    expect(await checkName(deps, 'qz')).toMatchObject({ status: 'taken' });
    expect(await checkName(deps, 'blog')).toMatchObject({ status: 'taken' });
  });
});

describe('updatePod: retargeted_at (a changed target is checked again as new)', () => {
  const later = new Date(NOW.getTime() + 3 * DAY);
  it('the first pointing sets pointed_at only', async () => {
    const u = await mkUser();
    const { deps } = mkDeps();
    const name = nm();
    expect(await pointed(deps, u, { name, ...target })).toMatchObject({ ok: true });
    expect(await row(name)).toMatchObject({ pointedAt: NOW, retargetedAt: null });
  });

  it('a CNAME change sets it', async () => {
    const u = await mkUser();
    const { deps } = mkDeps();
    const name = nm();
    await pointed(deps, u, { name, ...target });
    expect(await updatePod({ ...deps, now: () => later }, u, name, { host: 'netlify', target: 'x.netlify.app' })).toMatchObject({ ok: true });
    expect(await row(name)).toMatchObject({ pointedAt: NOW, retargetedAt: later });
  });

  it('an A change sets it; the same addresses in another order do not', async () => {
    const u = await mkUser();
    const { deps } = mkDeps();
    const name = nm();
    await pointed(deps, u, { name, host: 'server', target: '8.8.8.8, 1.1.1.1' });
    expect(await updatePod({ ...deps, now: () => later }, u, name, { host: 'server', target: '1.1.1.1, 8.8.8.8' })).toMatchObject({ ok: true });
    expect((await row(name)).retargetedAt).toBeNull();
    expect(await updatePod({ ...deps, now: () => later }, u, name, { host: 'server', target: '9.9.9.9' })).toMatchObject({ ok: true });
    expect((await row(name)).retargetedAt).toEqual(later);
  });

  it('a TXT-only edit does not set it', async () => {
    const u = await mkUser();
    const { deps } = mkDeps();
    const name = nm();
    await pointed(deps, u, { name, ...target });
    const r = await updatePod({ ...deps, now: () => later }, u, name, { ...target, txt: [{ preset: 'atproto', value: 'did=did:plc:abc' }] });
    expect(r).toMatchObject({ ok: true });
    expect((await row(name)).records['_atproto']).toBeDefined();
    expect((await row(name)).retargetedAt).toBeNull();
  });

  it('an edit the provider refuses for good puts the old retargeted_at back', async () => {
    const u = await mkUser();
    const { deps } = mkDeps();
    const name = nm();
    await pointed(deps, u, { name, ...target });
    const refusing = { applyPod: async () => { throw new DnsError('hard', false); }, listManaged: async () => [], deletePod: async () => {}, applyShared: async () => {} } as DnsProvider;
    expect(await updatePod({ ...deps, dns: refusing, now: () => later }, u, name, { host: 'netlify', target: 'x.netlify.app' })).toMatchObject({ ok: false, status: 409 });
    expect((await row(name)).retargetedAt).toBeNull();
  });
});
