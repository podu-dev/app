import { describe, it, expect, beforeAll } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { RecordingMailer } from '@/lib/mail/types';
import { auditLog, pods, providerAccounts, users } from '@/db/schema';
import type { Db } from '@/db/client';
import { RESERVE_DAYS } from '@/lib/pods/constants';
import { listMyPods, getPublicPod } from '@/lib/pods/queries';
import { claimPod, deletePod, updatePod, type Deps, type SessionUser } from '@/lib/pods/service';
import { EMAIL_AUTH_NEEDS_MX, presetNeedsA, TXT_AT_NEEDS_POINT } from '@/lib/pods/records';
import { GHPAGES_NEEDS_GITHUB } from '@/lib/pods/txt-presets';

const NOW = new Date('2026-11-22T12:00:00Z');
const DAY = 86_400_000;
const UNTIL = new Date(NOW.getTime() + 14 * DAY);
let db: Db;
let uid = 70_000;
let seq = 0;
const nm = () => `res${++seq}x`;
const vercel = { host: 'vercel' as const, target: 'cname.vercel-dns.com' };

beforeAll(async () => {
  db = await createTestDb();
});

async function mkUser(over: Partial<typeof users.$inferInsert> = {}): Promise<SessionUser> {
  const id = ++uid;
  await db.insert(users).values({ id, login: `r${id}`, ghCreatedAt: new Date(NOW.getTime() - 400 * DAY), ...over });
  return { id, login: `r${id}` };
}
const mkDeps = (now = NOW) => {
  const dns = new FakeDnsProvider();
  return { dns, deps: { db, dns, now: () => now } as Deps };
};
const row = async (name: string) => (await db.select().from(pods).where(eq(pods.name, name)))[0];

describe('claimPod: name only, reserved', () => {
  it('RESERVE_DAYS is 14', () => {
    expect(RESERVE_DAYS).toBe(14);
  });

  it('creates a reserved pod for 14 days with no DNS call and a claim audit row', async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const name = nm();
    const r = await claimPod(deps, u, { name });
    expect(r).toEqual({ ok: true, status: 'reserved', pod: { name, reservedUntil: UNTIL } });
    const p = await row(name);
    expect(p).toMatchObject({ status: 'reserved', host: null, records: {}, reservedUntil: UNTIL, pointedAt: null, reminder7At: null, reminder1At: null, dnsSyncedAt: null });
    expect(dns.calls).toEqual([]);
    expect(dns.sets).toEqual([]);
    const [a] = await db.select().from(auditLog).where(and(eq(auditLog.userId, u.id), eq(auditLog.action, 'claim')));
    expect(a.after).toEqual({ status: 'reserved', reservedUntil: UNTIL.toISOString() });
  });

  it('mails the owner "<name> is yours" with the pointing deadline and the pod page; no address, no mail', async () => {
    const u = await mkUser({ email: 'owner@example.com' });
    const mailer = new RecordingMailer();
    const { deps } = mkDeps();
    const name = nm();
    expect((await claimPod({ ...deps, mailer }, u, { name })).ok).toBe(true);
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]).toMatchObject({ to: 'owner@example.com', subject: `${name}.podu.dev is yours` });
    expect(mailer.sent[0].text).toContain('Point by: 6 December 2026');
    expect(mailer.sent[0].text).toContain(`/pods/${name}`);
    const noMail = await mkUser();
    expect((await claimPod({ ...deps, mailer }, noMail, { name: nm() })).ok).toBe(true);
    expect(mailer.sent).toHaveLength(1);
    // A refused claim sends nothing.
    expect((await claimPod({ ...deps, mailer }, u, { name })).ok).toBe(false);
    expect(mailer.sent).toHaveLength(1);
  });

  it('reserved pods count toward the limit', async () => {
    const u = await mkUser({ podLimit: 5, podLimitReason: 'test' });
    const { deps } = mkDeps();
    for (let i = 0; i < 5; i++) expect((await claimPod(deps, u, { name: nm() })).ok).toBe(true);
    expect(await claimPod(deps, u, { name: nm() })).toEqual({ ok: false, status: 403, error: "You've used all 5 pods. Delete one to claim another." });
  });

  it('another user cannot claim a reserved name', async () => {
    const [a, b] = [await mkUser(), await mkUser()];
    const { deps } = mkDeps();
    const name = nm();
    expect((await claimPod(deps, a, { name })).ok).toBe(true);
    expect(await claimPod(deps, b, { name })).toEqual({ ok: false, status: 409, error: `Taken. Try ${name}-dev or ${name}codes.` });
    expect((await row(name)).userId).toBe(a.id);
  });

  it('keeps the ban, account-age and request-only guards', async () => {
    const { deps } = mkDeps();
    expect(await claimPod(deps, await mkUser({ bannedAt: NOW }), { name: nm() })).toMatchObject({ ok: false, status: 403 });
    expect(await claimPod(deps, await mkUser({ ghCreatedAt: new Date(NOW.getTime() - 3 * DAY) }), { name: nm() })).toMatchObject({ ok: false, status: 403 });
    expect(await claimPod(deps, await mkUser(), { name: 'cloud' })).toMatchObject({ ok: false, status: 403 });
    expect(await claimPod(deps, await mkUser(), { name: 'admin' })).toMatchObject({ ok: false, status: 400 });
  });
});

describe('pointing a reserved pod (updatePod)', () => {
  it('a CNAME stops the clock: pending → DNS → active, pointed_at set, reserved_until and reminders cleared', async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const name = nm();
    await claimPod(deps, u, { name });
    await db.update(pods).set({ reminder7At: NOW }).where(eq(pods.name, name));
    const later = new Date(NOW.getTime() + 3 * DAY);
    const r = await updatePod({ ...deps, now: () => later }, u, name, vercel);
    expect(r).toEqual({ ok: true, status: 'active' });
    const p = await row(name);
    expect(p).toMatchObject({ status: 'active', host: 'vercel', pointedAt: later, reservedUntil: null, reminder7At: null, reminder1At: null, dnsSyncedAt: later });
    expect(dns.sets).toEqual([{ relativeName: name, type: 'CNAME', values: ['cname.vercel-dns.com'], podId: p.id }]);
  });

  it('A records stop the clock too, and a later edit keeps the first pointed_at', async () => {
    const u = await mkUser();
    const { deps } = mkDeps();
    const name = nm();
    await claimPod(deps, u, { name });
    expect(await updatePod(deps, u, name, { host: 'server', target: '8.8.8.8' })).toEqual({ ok: true, status: 'active' });
    const later = new Date(NOW.getTime() + DAY);
    expect((await updatePod({ ...deps, now: () => later }, u, name, vercel)).ok).toBe(true);
    expect((await row(name)).pointedAt).toEqual(NOW);
  });

  it('a TXT-only PATCH keeps the pod reserved with its clock and writes the TXT through the journal path', async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const name = nm();
    await claimPod(deps, u, { name });
    const r = await updatePod(deps, u, name, { txt: [{ preset: 'atproto', value: 'did=did:plc:abc' }] });
    expect(r).toEqual({ ok: true, status: 'reserved' });
    const p = await row(name);
    expect(p).toMatchObject({ status: 'reserved', host: null, reservedUntil: UNTIL, pointedAt: null, dnsError: null, dnsSyncedAt: null, records: { _atproto: { TXT: ['did=did:plc:abc'] } } });
    expect(dns.sets).toEqual([{ relativeName: `_atproto.${name}`, type: 'TXT', values: ['did=did:plc:abc'], podId: p.id }]);
    // Removing it again (an empty list) removes the DNS set.
    expect(await updatePod(deps, u, name, { txt: [] })).toEqual({ ok: true, status: 'reserved' });
    expect((await row(name)).records).toEqual({});
    expect(dns.sets).toEqual([]);
  });

  it('a TXT-only PATCH refuses TXT on the pod name and email records', async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const name = nm();
    await claimPod(deps, u, { name });
    expect(await updatePod(deps, u, name, { txt: [{ preset: 'at-other', value: 'hello' }] })).toEqual({ ok: false, status: 400, error: TXT_AT_NEEDS_POINT });
    expect(await updatePod(deps, u, name, { txt: [{ preset: 'search-console', value: 'google-site-verification=x' }] })).toEqual({ ok: false, status: 400, error: TXT_AT_NEEDS_POINT });
    expect(await updatePod(deps, u, name, { txt: [{ preset: 'fly', value: 'x' }] })).toEqual({ ok: false, status: 400, error: presetNeedsA('Fly.io') });
    expect(await updatePod(deps, u, name, { txt: [{ preset: 'dmarc', value: 'v=DMARC1; p=none' }] })).toEqual({ ok: false, status: 400, error: EMAIL_AUTH_NEEDS_MX });
    expect(await updatePod(deps, u, name, { txt: [{ preset: 'spf', value: 'v=spf1 -all' }] })).toEqual({ ok: false, status: 400, error: EMAIL_AUTH_NEEDS_MX });
    expect(await updatePod(deps, u, name, { mx: [{ priority: 10, host: 'mx.example.com' }] })).toMatchObject({ ok: false, status: 400 });
    expect((await row(name)).records).toEqual({});
    expect(dns.calls).toEqual([]);
  });

  it('a retryable DNS failure on a TXT-only PATCH keeps it reserved with dns_error for the sync', async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const name = nm();
    await claimPod(deps, u, { name });
    dns.failNext(1);
    expect(await updatePod(deps, u, name, { txt: [{ preset: 'atproto', value: 'did=did:plc:v' }] })).toEqual({ ok: true, status: 'reserved' });
    expect(await row(name)).toMatchObject({ status: 'reserved', dnsError: 'Simulated DNS failure' });
  });

  it('a pointed pod still needs a host and target', async () => {
    const u = await mkUser();
    const { deps } = mkDeps();
    const name = nm();
    await claimPod(deps, u, { name });
    await updatePod(deps, u, name, vercel);
    expect(await updatePod(deps, u, name, { txt: [] })).toEqual({ ok: false, status: 400, error: 'Choose where the pod points.' });
  });

  it('a permanent refusal while pointing puts the pod back to reserved with its clock', async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const name = nm();
    await claimPod(deps, u, { name });
    dns.untagged.push({ relativeName: name, type: 'MX' });
    expect(await updatePod(deps, u, name, vercel)).toMatchObject({ ok: false, status: 409 });
    expect(await row(name)).toMatchObject({ status: 'reserved', host: null, records: {}, reservedUntil: UNTIL, pointedAt: null });
  });
});

describe('deletePod on a reserved pod', () => {
  it('deletes the row with no DNS call when it holds no records', async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const name = nm();
    await claimPod(deps, u, { name });
    expect(await deletePod(deps, u, name)).toEqual({ ok: true, status: 'deleted' });
    expect(await row(name)).toBeUndefined();
    expect(dns.calls).toEqual([]);
  });

  it('removes its TXT records from DNS', async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const name = nm();
    await claimPod(deps, u, { name });
    await updatePod(deps, u, name, { txt: [{ preset: 'atproto', value: 'did=did:plc:v' }] });
    expect(await deletePod(deps, u, name)).toEqual({ ok: true, status: 'deleted' });
    expect(dns.sets).toEqual([]);
  });

  // The "nothing in DNS" decision is made on the row as locked in the delete's own transaction, not
  // on the row read before it. A pointing that lands between the read and the transaction must not be orphaned.
  it('a pointing that lands just before the delete transaction is removed from DNS, not orphaned', async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const name = nm();
    await claimPod(deps, u, { name });
    let fired = false;
    const racing = new Proxy(db, {
      get(target, prop) {
        if (prop === 'transaction' && !fired) {
          fired = true;
          return async (...args: Parameters<Db['transaction']>) => {
            expect(await updatePod(deps, u, name, vercel)).toEqual({ ok: true, status: 'active' });
            expect(dns.sets.map((s) => s.type)).toEqual(['CNAME']);
            return db.transaction(...args);
          };
        }
        const v = Reflect.get(target, prop, target);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    }) as Db;
    expect(await deletePod({ ...deps, db: racing }, u, name)).toEqual({ ok: true, status: 'deleted' });
    expect(fired).toBe(true);
    expect(await row(name)).toBeUndefined();
    expect(dns.sets).toEqual([]);
    const [a] = await db.select().from(auditLog).where(and(eq(auditLog.userId, u.id), eq(auditLog.action, 'delete')));
    expect(a.before).toMatchObject({ status: 'active', records: { '@': { CNAME: 'cname.vercel-dns.com' } } });
  });

  it('a pod that became suspended before the delete transaction is refused (403), no audit row, row kept', async () => {
    const u = await mkUser();
    const { dns, deps } = mkDeps();
    const name = nm();
    await claimPod(deps, u, { name });
    let fired = false;
    const racing = new Proxy(db, {
      get(target, prop) {
        if (prop === 'transaction' && !fired) {
          fired = true;
          return async (...args: Parameters<Db['transaction']>) => {
            await db.update(pods).set({ status: 'suspended' }).where(eq(pods.name, name));
            return db.transaction(...args);
          };
        }
        const v = Reflect.get(target, prop, target);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    }) as Db;
    expect(await deletePod({ ...deps, db: racing }, u, name)).toMatchObject({ ok: false, status: 403 });
    expect(await row(name)).toMatchObject({ status: 'suspended' });
    expect(await db.select().from(auditLog).where(and(eq(auditLog.userId, u.id), eq(auditLog.action, 'delete')))).toEqual([]);
    expect(dns.calls).toEqual([]);
  });
});

describe('readers', () => {
  it('My Pods shows reservedUntil and the derived state', async () => {
    const u = await mkUser();
    const { deps } = mkDeps();
    const name = nm();
    await claimPod(deps, u, { name });
    const [p] = await listMyPods({ ...deps, now: () => new Date(NOW.getTime() + DAY) }, u);
    expect(p).toMatchObject({ name, status: 'reserved', host: null, records: {}, reservedUntil: UNTIL.toISOString(), state: { key: 'reserved', label: 'Reserved · not pointed yet', tone: 'muted', daysLeft: 13 } });
  });

  it('My Pods lists TXT rows with their presets; GitHub Pages is named from the session login, lower case', async () => {
    const u = await mkUser();
    const { deps } = mkDeps();
    const name = nm();
    await claimPod(deps, u, { name });
    // GitHub shows the login with its capitals; DNS names are lower case.
    const shown = { ...u, login: u.login.toUpperCase() };
    const ghName = `_github-pages-challenge-${u.login.toLowerCase()}`;
    expect(await updatePod(deps, shown, name, { txt: [{ preset: 'atproto', value: 'did=did:plc:v' }, { preset: 'ghpages', value: 'abc123' }] })).toEqual({ ok: true, status: 'reserved' });
    expect((await row(name)).records).toEqual({ _atproto: { TXT: ['did=did:plc:v'] }, [ghName]: { TXT: ['abc123'] } });
    const [p] = await listMyPods(deps, shown);
    expect(p.txt).toEqual([
      { preset: 'atproto', name: '_atproto', value: 'did=did:plc:v' },
      { preset: 'ghpages', name: ghName, value: 'abc123' },
    ]);
  });

  it('GitHub Pages uses the linked GitHub login, never a GitLab one; with no GitHub account linked it is refused', async () => {
    const lab = await mkUser();
    const linked = await mkUser();
    const account = (userId: number, provider: 'github' | 'gitlab', pid: string, login: string) => ({ userId, provider, providerAccountId: pid, login, accountCreatedAt: new Date('2020-01-01') });
    await db.insert(providerAccounts).values([
      account(lab.id, 'gitlab', String(lab.id), lab.login),
      account(linked.id, 'gitlab', String(linked.id), linked.login),
      account(linked.id, 'github', '88001', 'Linked-GH'),
    ]);
    const { deps } = mkDeps();
    const [n1, n2] = [nm(), nm()];
    await claimPod(deps, lab, { name: n1 });
    await claimPod(deps, linked, { name: n2 });
    const gh = { txt: [{ preset: 'ghpages' as const, value: 'abc123' }] };
    expect(await updatePod(deps, lab, n1, gh)).toEqual({ ok: false, status: 400, error: GHPAGES_NEEDS_GITHUB });
    expect((await row(n1)).records).toEqual({});
    expect(await updatePod(deps, linked, n2, gh)).toEqual({ ok: true, status: 'reserved' });
    expect((await row(n2)).records).toEqual({ '_github-pages-challenge-linked-gh': { TXT: ['abc123'] } });
    const [p] = await listMyPods(deps, linked);
    expect(p.txt).toEqual([{ preset: 'ghpages', name: '_github-pages-challenge-linked-gh', value: 'abc123' }]);
  });

  it('a stored name no preset makes is listed as a custom record (or with preset null when the custom rules refuse it), not an error', async () => {
    const u = await mkUser();
    const { deps } = mkDeps();
    const name = nm();
    await claimPod(deps, u, { name });
    await db.update(pods).set({ records: { _legacy: { TXT: ['x'] }, _psl: { TXT: ['y'] } } }).where(eq(pods.name, name));
    const [p] = await listMyPods(deps, u);
    // JSONB keeps its own key order, so the rows are compared as a set.
    expect(p.txt).toHaveLength(2);
    expect(p.txt).toEqual(
      expect.arrayContaining([
        { preset: 'custom', name: '_legacy', value: 'x' },
        { preset: null, name: '_psl', value: 'y' },
      ]),
    );
  });

  it('the public record of a reserved pod: taken, reserved, its live `_x` TXT records', async () => {
    const u = await mkUser();
    const { deps } = mkDeps();
    const name = nm();
    await claimPod(deps, u, { name });
    expect(await getPublicPod(deps, name)).toMatchObject({ name, status: 'reserved', records: {}, lastScan: null });
    await updatePod(deps, u, name, { txt: [{ preset: 'atproto', value: 'did=did:plc:v' }] });
    expect(await getPublicPod(deps, name)).toMatchObject({ name, status: 'reserved', records: { _atproto: { TXT: ['did=did:plc:v'] } }, lastScan: null });
  });
});
