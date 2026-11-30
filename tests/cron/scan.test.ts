import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { pods, users } from '@/db/schema';
import { runScan } from '@/lib/cron/scan';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { RecordingMailer } from '@/lib/mail/types';
import { getPublicPod } from '@/lib/pods/queries';
import { toRecordSets } from '@/lib/pods/records';
import type { Deps } from '@/lib/pods/service';
import { createTestDb } from '../helpers/db';
import { auditFor, daysAgo, mkPod, mkUser, NOW, podById } from './helpers';

const RR = { A: 1, NS: 2, SOA: 6, AAAA: 28 } as const;
type Net = {
  dns?: Record<string, (keyof typeof RR)[]>;
  https?: Record<string, number | 'fail'>;
  http?: Record<string, number | 'fail'>;
};
type Seen = { url: string; init?: RequestInit };

function network(n: Net) {
  const seen: Seen[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const impl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    seen.push({ url, init });
    const u = new URL(url);
    if (u.hostname === 'cloudflare-dns.com') {
      const name = u.searchParams.get('name')!;
      const type = u.searchParams.get('type') as keyof typeof RR;
      const types = n.dns?.[name];
      if (!types) return Response.json({ Status: 3 });
      return Response.json(types.includes(type) ? { Status: 0, Answer: [{ type: RR[type], data: 'x' }] } : { Status: 0 });
    }
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise((r) => setTimeout(r, 5));
    inFlight--;
    const v = (u.protocol === 'https:' ? n.https : n.http)?.[u.hostname] ?? 'fail';
    if (v === 'fail') throw new TypeError('fetch failed');
    return new Response(null, { status: v });
  });
  return { impl: impl as unknown as typeof fetch, seen, max: () => maxInFlight, heads: () => seen.filter((s) => s.init?.method === 'HEAD') };
}

const PERSONAL = /@|example|user\d|pod\d+x|podu\.dev/;
let db: Db;
beforeEach(async () => {
  db = await createTestDb();
  process.env.MAIL_ADMIN_TO = 'owner-admin@example.org';
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  delete process.env.MAIL_ADMIN_TO;
  vi.restoreAllMocks();
});

function mk(flagged: string[] = []) {
  const dns = new FakeDnsProvider();
  const mailer = new RecordingMailer();
  const isUnsafeTarget = vi.fn(async (t: string) => flagged.includes(t));
  const deps: Deps = { db, dns, mailer, now: () => NOW, isUnsafeTarget };
  return { dns, mailer, deps, isUnsafeTarget };
}
const host = (name: string) => `${name}.podu.dev`;
const healthy = (name: string): Net => ({ dns: { [host(name)]: ['A'] }, https: { [host(name)]: 200 } });

describe('runScan', () => {
  it('writes boolean last_scan {at, safe_browsing, resolves, reaches}; a healthy pod stays active and reads clean publicly', async () => {
    const { deps } = mk();
    const u = await mkUser(db);
    const p = await mkPod(db, u.id);
    const net = network(healthy(p.name));
    const s = await runScan(deps, { fetch: net.impl });
    expect(s).toMatchObject({ ok: true, scanned: 1, healthy: 1, broken: 0 });
    const row = await podById(db, p.id);
    expect(row.lastScan).toEqual({ at: NOW.toISOString(), safe_browsing: false, resolves: true, reaches: true });
    expect(row.status).toBe('active');
    expect((await getPublicPod(deps, p.name))!.lastScan).toEqual({ at: NOW.toISOString(), clean: true });
  });

  it('HEAD https://<pod>.podu.dev/ without following redirects and with a timeout; any status counts; falls back to http://', async () => {
    const { deps } = mk();
    const u = await mkUser(db);
    const a = await mkPod(db, u.id);
    const b = await mkPod(db, u.id);
    const net = network({ dns: { [host(a.name)]: ['A'], [host(b.name)]: ['A'] }, https: { [host(a.name)]: 503 }, http: { [host(b.name)]: 301 } });
    await runScan(deps, { fetch: net.impl });
    expect((await podById(db, a.id)).lastScan).toMatchObject({ reaches: true });
    expect((await podById(db, b.id)).lastScan).toMatchObject({ reaches: true });
    const head = net.heads().find((h) => h.url === `https://${host(a.name)}/`)!;
    expect(head.init).toMatchObject({ method: 'HEAD', redirect: 'manual' });
    expect(head.init!.signal).toBeInstanceOf(AbortSignal);
    expect(net.heads().map((h) => h.url)).toContain(`http://${host(b.name)}/`);
    expect(net.heads().map((h) => h.url)).not.toContain(`http://${host(a.name)}/`);
  });

  it('health alerts off (users.notify_health false): the pod is still marked broken, but no mail goes', async () => {
    const { deps, mailer } = mk();
    const u = await mkUser(db, { notifyHealth: false });
    const p = await mkPod(db, u.id);
    const net = network({ dns: { [host(p.name)]: ['A'] } });
    expect(await runScan(deps, { fetch: net.impl })).toMatchObject({ broken: 1, notified: 0 });
    const row = await podById(db, p.id);
    expect(row).toMatchObject({ status: 'broken' });
    expect(row.brokenSince).toEqual(NOW);
    expect(mailer.sent).toHaveLength(0);
    await db.update(users).set({ notifyHealth: true }).where(eq(users.id, u.id));
    const ok = network({ dns: { [host(p.name)]: ['A'] }, https: { [host(p.name)]: 200 } });
    const t1 = new Date(NOW.getTime() + 7 * 86_400_000);
    await runScan({ ...deps, now: () => t1 }, { fetch: ok.impl });
    expect((await podById(db, p.id)).status).toBe('active');
    const t2 = new Date(t1.getTime() + 7 * 86_400_000);
    await runScan({ ...deps, now: () => t2 }, { fetch: net.impl });
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]).toMatchObject({ to: u.email });
  });

  it('first failure: broken, broken_since set, owner mailed once; a later failing scan mails nothing more', async () => {
    const { deps, mailer } = mk();
    const u = await mkUser(db);
    const p = await mkPod(db, u.id);
    const net = network({ dns: { [host(p.name)]: ['A'] } });
    expect(await runScan(deps, { fetch: net.impl })).toMatchObject({ broken: 1, notified: 1 });
    let row = await podById(db, p.id);
    expect(row).toMatchObject({ status: 'broken', unresolvedSince: null });
    expect(row.brokenSince).toEqual(NOW);
    expect(row.lastScan).toEqual({ at: NOW.toISOString(), safe_browsing: false, resolves: true, reaches: false });
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]).toMatchObject({ to: u.email, subject: `${host(p.name)} isn't reaching its target` });

    const later = new Date(NOW.getTime() + 7 * 86_400_000);
    await runScan({ ...deps, now: () => later }, { fetch: net.impl });
    row = await podById(db, p.id);
    expect(row.brokenSince).toEqual(NOW);
    expect(row.lastScan!.at).toBe(later.toISOString());
    expect(mailer.sent).toHaveLength(1);
  });

  it('not resolving sets unresolved_since; resolving again (still not reaching) clears it', async () => {
    const { deps } = mk();
    const u = await mkUser(db);
    const p = await mkPod(db, u.id);
    await runScan(deps, { fetch: network({}).impl });
    expect((await podById(db, p.id)).unresolvedSince).toEqual(NOW);
    expect((await podById(db, p.id)).lastScan).toMatchObject({ resolves: false, reaches: false });
    const later = new Date(NOW.getTime() + 7 * 86_400_000);
    await runScan({ ...deps, now: () => later }, { fetch: network({ dns: { [host(p.name)]: ['A'] } }).impl });
    const row = await podById(db, p.id);
    expect(row).toMatchObject({ status: 'broken', unresolvedSince: null });
    expect(row.brokenSince).toEqual(NOW);
  });

  it('releases a pod unresolved for 14 days (dangling): DNS gone, row gone, audit release, owner mailed', async () => {
    const { deps, dns, mailer } = mk();
    const u = await mkUser(db);
    const old = await mkPod(db, u.id, { status: 'broken', brokenSince: daysAgo(20), unresolvedSince: daysAgo(14), lastScan: { at: daysAgo(7).toISOString(), safe_browsing: false, resolves: false, reaches: false } });
    const young = await mkPod(db, u.id, { status: 'broken', brokenSince: daysAgo(20), unresolvedSince: daysAgo(13), lastScan: { at: daysAgo(7).toISOString(), safe_browsing: false, resolves: false, reaches: false } });
    for (const p of [old, young]) await dns.applyPod(p.id, p.name, toRecordSets(p.name, p.records));
    const s = await runScan(deps, { fetch: network({}).impl });
    expect(s).toMatchObject({ scanned: 2, released: 1, notified: 0 });
    expect(await podById(db, old.id)).toBeUndefined();
    expect(dns.sets.map((x) => x.podId)).toEqual([young.id]);
    expect(await auditFor(db, old.name)).toMatchObject([{ action: 'release', actor: 'system', before: { reason: 'dangling' } }]);
    expect(mailer.sent.map((m) => m.subject)).toEqual([`${host(old.name)} has been released`]);
    expect((await podById(db, young.id)).status).toBe('broken');
  });

  it('recovers: both true → active, broken_since, unresolved_since and inactive_warned_at cleared', async () => {
    const { deps, mailer } = mk();
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { status: 'broken', brokenSince: daysAgo(100), unresolvedSince: daysAgo(3), inactiveWarnedAt: daysAgo(5) });
    expect(await runScan(deps, { fetch: network(healthy(p.name)).impl })).toMatchObject({ recovered: 1 });
    expect(await podById(db, p.id)).toMatchObject({ status: 'active', brokenSince: null, unresolvedSince: null, inactiveWarnedAt: null });
    expect(mailer.sent).toEqual([]);
  });

  it('a Safe Browsing hit on the target suspends at once: DNS deleted, owner and admin mailed, flagged publicly as taken down', async () => {
    const { deps, dns, mailer, isUnsafeTarget } = mk(['evil.example.net']);
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { records: { '@': { CNAME: 'evil.example.net' }, _verify: { TXT: ['t'] } } });
    await dns.applyPod(p.id, p.name, toRecordSets(p.name, p.records));
    const s = await runScan(deps, { fetch: network(healthy(p.name)).impl });
    expect(s).toMatchObject({ suspended: 1, healthy: 0 });
    expect(isUnsafeTarget.mock.calls.map((c) => c[0]).sort()).toEqual(['evil.example.net', host(p.name)].sort());
    const row = await podById(db, p.id);
    expect(row.status).toBe('suspended');
    expect(row.lastScan).toMatchObject({ safe_browsing: true });
    expect(dns.sets).toEqual([]);
    expect(mailer.sent.map((m) => m.to).sort()).toEqual([u.email, 'owner-admin@example.org'].sort());
    expect((await auditFor(db, p.name))[0]).toMatchObject({ action: 'takedown', after: { reason: 'safe_browsing' } });
    expect((await getPublicPod(deps, p.name))!.status).toBe('taken-down');
  });

  it('a Safe Browsing hit on the pod URL itself, or on one of two A addresses, also suspends', async () => {
    const u = await mkUser(db);
    const a = await mkPod(db, u.id);
    const b = await mkPod(db, u.id, { host: 'server', records: { '@': { A: ['203.0.113.10', '203.0.113.11'] } } });
    const { deps } = mk([host(a.name), '203.0.113.11']);
    await runScan(deps, { fetch: network({}).impl });
    expect((await podById(db, a.id)).status).toBe('suspended');
    expect((await podById(db, b.id)).status).toBe('suspended');
  });

  it('a flagged scan stored on a not-suspended pod is readable as flagged (shape check for the lookup)', async () => {
    const { deps } = mk();
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { lastScan: { at: daysAgo(1).toISOString(), safe_browsing: true, resolves: true, reaches: true } });
    expect((await getPublicPod(deps, p.name))!.lastScan).toEqual({ at: daysAgo(1).toISOString(), clean: false });
  });

  it('NS pods: resolves from an NS (or SOA) answer, no HEAD request, reaches = resolves', async () => {
    const { deps } = mk();
    const u = await mkUser(db);
    const ok = await mkPod(db, u.id, { host: 'ns', records: { '@': { NS: ['ns1.example.net', 'ns2.example.net'] } } });
    const lame = await mkPod(db, u.id, { host: 'ns', records: { '@': { NS: ['ns1.example.net', 'ns2.example.net'] } } });
    const net = network({ dns: { [host(ok.name)]: ['SOA'] } });
    await runScan(deps, { fetch: net.impl });
    expect(await podById(db, ok.id)).toMatchObject({ status: 'active', lastScan: { resolves: true, reaches: true, safe_browsing: false } });
    expect(await podById(db, lame.id)).toMatchObject({ status: 'broken', lastScan: { resolves: false, reaches: false } });
    expect(net.heads()).toEqual([]);
  });

  it('picks only active/broken pods last scanned over 6 days ago (never-scanned first), at most 25', async () => {
    const { deps } = mk();
    const u = await mkUser(db);
    const scanned = (days: number) => ({ at: daysAgo(days).toISOString(), safe_browsing: false, resolves: true, reaches: true });
    const fresh = await mkPod(db, u.id, { lastScan: scanned(5) });
    const others = [];
    for (const status of ['pending', 'suspended', 'deleting']) others.push(await mkPod(db, u.id, { status }));
    const due = [];
    for (let i = 0; i < 24; i++) due.push(await mkPod(db, u.id, { lastScan: scanned(7 + i) }));
    const never = [await mkPod(db, u.id), await mkPod(db, u.id, { status: 'broken', brokenSince: daysAgo(1) })];
    const s = await runScan(deps, { fetch: network({}).impl });
    expect(s.scanned).toBe(25);
    for (const p of never) expect((await podById(db, p.id)).lastScan!.at).toBe(NOW.toISOString());
    expect((await podById(db, due[0].id)).lastScan!.at).toBe(daysAgo(7).toISOString());
    expect((await podById(db, due[23].id)).lastScan!.at).toBe(NOW.toISOString());
    expect((await podById(db, fresh.id)).lastScan!.at).toBe(daysAgo(5).toISOString());
    for (const p of others) expect((await podById(db, p.id)).lastScan).toBeNull();
  });

  it('checks 8 pods at a time', async () => {
    const { deps } = mk();
    const u = await mkUser(db);
    const net: Net = { dns: {}, https: {} };
    for (let i = 0; i < 20; i++) {
      const p = await mkPod(db, u.id);
      net.dns![host(p.name)] = ['A'];
      net.https![host(p.name)] = 200;
    }
    const n = network(net);
    expect((await runScan(deps, { fetch: n.impl })).scanned).toBe(20);
    expect(n.max()).toBe(8);
  });

  it('stops starting new groups after the time budget', async () => {
    const { deps } = mk();
    const u = await mkUser(db);
    for (let i = 0; i < 20; i++) await mkPod(db, u.id);
    let t = 0;
    const s = await runScan(deps, { fetch: network({}).impl, budgetMs: 1000, elapsedMs: () => (t += 600) });
    expect(s.scanned).toBe(8);
  });

  it('never overwrites a pod that was suspended while it was being scanned', async () => {
    const { deps } = mk();
    const u = await mkUser(db);
    const p = await mkPod(db, u.id);
    deps.isUnsafeTarget = async () => {
      await db.update(pods).set({ status: 'suspended' }).where(eq(pods.id, p.id));
      return false;
    };
    const s = await runScan(deps, { fetch: network({}).impl });
    expect(s).toMatchObject({ scanned: 1, skipped: 1, broken: 0 });
    expect(await podById(db, p.id)).toMatchObject({ status: 'suspended', lastScan: null, brokenSince: null });
  });

  it('one pod failing (a thrown error) is counted and logged by class; the others are still scanned', async () => {
    const { deps } = mk();
    const u = await mkUser(db);
    const bad = await mkPod(db, u.id, { records: { '@': { CNAME: 'boom.example.net' } } });
    const good = await mkPod(db, u.id);
    deps.isUnsafeTarget = async (t) => {
      if (t === 'boom.example.net') throw new Error('detail boom.example.net');
      return false;
    };
    const s = await runScan(deps, { fetch: network(healthy(good.name)).impl });
    expect(s).toMatchObject({ scanned: 2, failed: 1, healthy: 1 });
    expect((await podById(db, bad.id)).lastScan).toBeNull();
    expect(vi.mocked(console.error).mock.calls.flat().join(' ')).not.toContain('boom');
  });

  it('a second run right after changes nothing; the summary holds counts only', async () => {
    const { deps, mailer } = mk();
    const u = await mkUser(db);
    const a = await mkPod(db, u.id);
    await mkPod(db, u.id);
    const net = network(healthy(a.name));
    const first = await runScan(deps, { fetch: net.impl });
    const snapshot = JSON.stringify(await db.select().from(pods));
    const mails = mailer.sent.length;
    const second = await runScan(deps, { fetch: net.impl });
    expect(second.scanned).toBe(0);
    expect(JSON.stringify(await db.select().from(pods))).toBe(snapshot);
    expect(mailer.sent.length).toBe(mails);
    expect(JSON.stringify(first)).not.toMatch(PERSONAL);
    expect(Object.values(first).every((v) => typeof v === 'number' || typeof v === 'boolean')).toBe(true);
  });
});
