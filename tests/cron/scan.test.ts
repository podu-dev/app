import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { aiUsage, pods, users } from '@/db/schema';
import { AI_CHECKS_PER_RUN, FIRST_WEEK_DAYS, FIRST_WEEK_RESCAN_HOURS, aiEligible, runScan } from '@/lib/cron/scan';
import type { AiClient } from '@/lib/security/ai-page-check';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { RecordingMailer } from '@/lib/mail/types';
import { getPublicPod } from '@/lib/pods/queries';
import { toRecordSets } from '@/lib/pods/records';
import type { Deps } from '@/lib/pods/service';
import { createTestDb } from '../helpers/db';
import { auditFor, daysAgo, mkPod, mkUser, NOW, podById } from './helpers';

const RR = { A: 1, NS: 2, SOA: 6, AAAA: 28 } as const;
type Net = {
  /** host → record types that answer. Missing host = NXDOMAIN. */
  dns?: Record<string, (keyof typeof RR)[]>;
  /** host → HTTP status for HEAD, or 'fail' (network error / timeout). Missing = fail. */
  https?: Record<string, number | 'fail'>;
  http?: Record<string, number | 'fail'>;
};
type Seen = { url: string; init?: RequestInit };

/** A fake network: DoH answers and HEAD responses. Never the real one. */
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
    // Turned back on later: the next first failure (after a recovery) mails again.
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
    // The oldest 23 of the 24 due pods were scanned; the most recently scanned one (7 days) waits.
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

  describe('first week: daily re-check', () => {
    const HOUR = 3_600_000;
    const hoursAgo = (h: number) => new Date(NOW.getTime() - h * HOUR);
    const scannedAt = (at: Date) => ({ at: at.toISOString(), safe_browsing: false, resolves: true, reaches: true });
    const wasScanned = async (id: number) => (await podById(db, id)).lastScan?.at === NOW.toISOString();

    it('states the numbers: 7 days, every 20 hours', () => {
      expect(FIRST_WEEK_DAYS).toBe(7);
      expect(FIRST_WEEK_RESCAN_HOURS).toBe(20);
    });

    it('a pod pointed 2 days ago is due 21 hours after its last scan, not 10 hours after', async () => {
      const { deps } = mk();
      const u = await mkUser(db);
      const due = await mkPod(db, u.id, { pointedAt: daysAgo(2), lastScan: scannedAt(hoursAgo(21)) });
      const fresh = await mkPod(db, u.id, { pointedAt: daysAgo(2), lastScan: scannedAt(hoursAgo(10)) });
      expect((await runScan(deps, { fetch: network(healthy(due.name)).impl })).scanned).toBe(1);
      expect(await wasScanned(due.id)).toBe(true);
      expect(await wasScanned(fresh.id)).toBe(false);
    });

    it('a pod pointed 10 days ago and scanned 2 days ago is not due', async () => {
      const { deps } = mk();
      const u = await mkUser(db);
      const p = await mkPod(db, u.id, { pointedAt: daysAgo(10), lastScan: scannedAt(daysAgo(2)) });
      expect((await runScan(deps, { fetch: network({}).impl })).scanned).toBe(0);
      expect(await wasScanned(p.id)).toBe(false);
    });

    it('a retarget starts a new first week: pointed long ago, retargeted 3 days ago, scanned 21 hours ago is due', async () => {
      const { deps } = mk();
      const u = await mkUser(db);
      const p = await mkPod(db, u.id, { pointedAt: daysAgo(60), retargetedAt: daysAgo(3), lastScan: scannedAt(hoursAgo(21)) });
      expect((await runScan(deps, { fetch: network({}).impl })).scanned).toBe(1);
      expect(await wasScanned(p.id)).toBe(true);
    });

    it('retargeted after its last scan is due at once, even an old pod scanned an hour before', async () => {
      const { deps } = mk();
      const u = await mkUser(db);
      const p = await mkPod(db, u.id, { pointedAt: daysAgo(60), retargetedAt: hoursAgo(0.5), lastScan: scannedAt(hoursAgo(1)) });
      const before = await mkPod(db, u.id, { pointedAt: daysAgo(60), retargetedAt: hoursAgo(2), lastScan: scannedAt(hoursAgo(1)) });
      expect((await runScan(deps, { fetch: network({}).impl })).scanned).toBe(1);
      expect(await wasScanned(p.id)).toBe(true);
      expect(await wasScanned(before.id)).toBe(false);
    });

    it('a never-scanned pod is due', async () => {
      const { deps } = mk();
      const u = await mkUser(db);
      const p = await mkPod(db, u.id, { pointedAt: hoursAgo(1) });
      expect((await runScan(deps, { fetch: network({}).impl })).scanned).toBe(1);
      expect(await wasScanned(p.id)).toBe(true);
    });

    it('order: never scanned first, then retargeted since the last scan, then the oldest last scan', async () => {
      const { deps } = mk();
      const u = await mkUser(db);
      const old = [];
      for (let i = 0; i < 24; i++) old.push(await mkPod(db, u.id, { lastScan: scannedAt(daysAgo(30 + i)) }));
      const retargeted = await mkPod(db, u.id, { pointedAt: daysAgo(60), retargetedAt: hoursAgo(0.5), lastScan: scannedAt(hoursAgo(1)) });
      const never = await mkPod(db, u.id);
      expect((await runScan(deps, { fetch: network({}).impl })).scanned).toBe(25);
      expect(await wasScanned(never.id)).toBe(true);
      expect(await wasScanned(retargeted.id)).toBe(true);
      // Of the 24 old pods, the most recently scanned one (30 days ago) waits.
      expect(await wasScanned(old[0].id)).toBe(false);
      expect(await wasScanned(old[23].id)).toBe(true);
    });
  });

  describe('AI page check (first week only, flags for the admin only)', () => {
    const HOUR = 3_600_000;
    const USAGE = { input_tokens: 1000, output_tokens: 50 };
    type V = { verdict: 'phishing' | 'suspicious' | 'clean'; brand: string | null; reason: string };
    /** A fake model client answering every call with `verdict` (or the next one of a list). Never the real API. */
    function fakeAi(...verdicts: V[]) {
      const pages: string[] = [];
      const signals: (AbortSignal | undefined)[] = [];
      const client: AiClient = {
        messages: {
          create: vi.fn(async (p, o) => {
            pages.push(p.messages[0].content);
            signals.push(o?.signal);
            const v = verdicts.length > 1 ? verdicts.shift()! : verdicts[0];
            return { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(v) }], usage: USAGE };
          }),
        },
      };
      return { client, pages, signals };
    }
    const PHISH: V = { verdict: 'phishing', brand: 'Example Bank', reason: 'A bank sign-in form posting to another host.' };
    const CLEAN: V = { verdict: 'clean', brand: null, reason: 'A personal portfolio.' };
    /** Healthy pod network plus a page body for GET. */
    function site(names: string[], page = '<title>Hi</title>') {
      const n: Net = { dns: {}, https: {} };
      for (const name of names) {
        n.dns![host(name)] = ['A'];
        n.https![host(name)] = 200;
      }
      const inner = network(n);
      const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (init?.method === 'GET') return new Response(page, { headers: { 'content-type': 'text/html' } });
        return inner.impl(input, init);
      }) as typeof fetch;
      return impl;
    }
    const newPod = (userId: number, over = {}) => mkPod(db, userId, { pointedAt: new Date(NOW.getTime() - 2 * HOUR), ...over });

    it('a new healthy pod gets checked; a phishing verdict is stored with flaggedAt, audit-logged and mailed to the admin once', async () => {
      const { deps, mailer } = mk();
      const u = await mkUser(db);
      const p = await newPod(u.id);
      const ai = fakeAi(PHISH);
      const s = await runScan(deps, { fetch: site([p.name]), ai: ai.client });
      expect(s).toMatchObject({ scanned: 1, healthy: 1, suspended: 0, aiChecked: 1, aiFlagged: 1, aiSkipped: 0 });
      const row = await podById(db, p.id);
      expect(row.status).toBe('active');
      expect(row.aiCheck).toEqual({ at: NOW.toISOString(), verdict: 'phishing', brand: 'Example Bank', reason: PHISH.reason, url: `https://${host(p.name)}/`, flaggedAt: NOW.toISOString() });
      expect(await auditFor(db, p.name)).toMatchObject([{ action: 'pod.ai_flagged', actor: 'system', after: { verdict: 'phishing', brand: 'Example Bank' } }]);
      // The admin only: never the owner.
      expect(mailer.sent.map((m) => m.to)).toEqual(['owner-admin@example.org']);
      expect(mailer.sent[0].subject).toBe(`AI page check flagged ${host(p.name)}`);
      expect(mailer.sent[0].text).toContain('Nothing was changed. Review the pod and take it down if needed.');
      expect(mailer.sent[0].text).toContain(`/admin/pods/${p.name}`);
      expect(await db.select().from(aiUsage)).toMatchObject([{ calls: 1 }]);

      // 21 hours later, the same verdict: checked again, flaggedAt carried, no new mail or audit row.
      const later = new Date(NOW.getTime() + 21 * HOUR);
      const s2 = await runScan({ ...deps, now: () => later }, { fetch: site([p.name]), ai: ai.client });
      expect(s2).toMatchObject({ scanned: 1, aiChecked: 1, aiFlagged: 1 });
      expect((await podById(db, p.id)).aiCheck).toMatchObject({ at: later.toISOString(), flaggedAt: NOW.toISOString() });
      expect(mailer.sent).toHaveLength(1);
      expect(await auditFor(db, p.name)).toHaveLength(1);
    });

    it('a clean result clears the flag; flagged again later mails again', async () => {
      const { deps, mailer } = mk();
      const u = await mkUser(db);
      const p = await newPod(u.id, { aiCheck: { at: new Date(NOW.getTime() - 21 * HOUR).toISOString(), verdict: 'suspicious', reason: 'x', url: 'https://x/', flaggedAt: new Date(NOW.getTime() - 21 * HOUR).toISOString() } });
      await runScan(deps, { fetch: site([p.name]), ai: fakeAi(CLEAN).client });
      expect((await podById(db, p.id)).aiCheck).not.toHaveProperty('flaggedAt');
      expect(mailer.sent).toHaveLength(0);
      const later = new Date(NOW.getTime() + 21 * HOUR);
      await runScan({ ...deps, now: () => later }, { fetch: site([p.name]), ai: fakeAi(PHISH).client });
      expect((await podById(db, p.id)).aiCheck).toMatchObject({ flaggedAt: later.toISOString() });
      expect(mailer.sent).toHaveLength(1);
    });

    it('never suspends, never touches DNS, never mails the owner, never runs on old pods', async () => {
      const { deps, dns, mailer } = mk();
      const u = await mkUser(db);
      const old = await mkPod(db, u.id, { pointedAt: new Date(NOW.getTime() - 30 * 86_400_000) });
      const fresh = await newPod(u.id);
      const ai = fakeAi(PHISH);
      const s = await runScan(deps, { fetch: site([old.name, fresh.name]), ai: ai.client });
      expect(s).toMatchObject({ scanned: 2, healthy: 2, aiChecked: 1, suspended: 0 });
      expect(ai.pages).toHaveLength(1);
      expect(ai.pages[0]).toContain(host(fresh.name));
      expect((await podById(db, old.id)).aiCheck).toBeNull();
      expect(dns.calls).toEqual([]);
      expect(mailer.sent.every((m) => m.to !== u.email)).toBe(true);
    });

    it('not reaching, or suspended by Safe Browsing: no AI check', async () => {
      const u = await mkUser(db);
      const down = await newPod(u.id);
      const flagged = await newPod(u.id, { records: { '@': { CNAME: 'evil.example.net' } } });
      const { deps } = mk(['evil.example.net']);
      const ai = fakeAi(CLEAN);
      const s = await runScan(deps, { fetch: site([flagged.name]), ai: ai.client });
      expect(s).toMatchObject({ suspended: 1, broken: 1, aiChecked: 0 });
      expect(ai.pages).toEqual([]);
      expect((await podById(db, down.id)).aiCheck).toBeNull();
    });

    it(`at most ${AI_CHECKS_PER_RUN} checks per run; the rest count as skipped and stay eligible`, async () => {
      const { deps } = mk();
      const u = await mkUser(db);
      const ps = [];
      for (let i = 0; i < 9; i++) ps.push(await newPod(u.id));
      const ai = fakeAi(CLEAN);
      const s = await runScan(deps, { fetch: site(ps.map((p) => p.name)), ai: ai.client });
      expect(s).toMatchObject({ scanned: 9, aiChecked: AI_CHECKS_PER_RUN, aiSkipped: 9 - AI_CHECKS_PER_RUN });
      const rows = await Promise.all(ps.map((p) => podById(db, p.id)));
      const unchecked = rows.filter((r) => r.aiCheck === null);
      expect(unchecked).toHaveLength(3);
      for (const r of unchecked) expect(aiEligible(r, NOW)).toBe(true);
    });

    it('only with 20 s of the run left', async () => {
      const { deps } = mk();
      const u = await mkUser(db);
      const p = await newPod(u.id);
      const ai = fakeAi(CLEAN);
      // 15 s of a 30 s run already used: the scan itself still runs, the check waits.
      const s = await runScan(deps, { fetch: site([p.name]), ai: ai.client, budgetMs: 30_000, elapsedMs: () => 15_000 });
      expect(s).toMatchObject({ scanned: 1, aiChecked: 0, aiSkipped: 1 });
    });

    it('the check gets a deadline: the time left minus 5 s, passed to the page reads and the model call', async () => {
      const { deps } = mk();
      const u = await mkUser(db);
      const p = await newPod(u.id);
      const ai = fakeAi(CLEAN);
      const timeout = vi.spyOn(AbortSignal, 'timeout');
      // 8 s of a 30 s run used: 22 s left, so the check must end within 17 s.
      const s = await runScan(deps, { fetch: site([p.name]), ai: ai.client, budgetMs: 30_000, elapsedMs: () => 8_000 });
      expect(s).toMatchObject({ aiChecked: 1 });
      expect(timeout).toHaveBeenCalledWith(17_000);
      const deadline = timeout.mock.results[timeout.mock.calls.findIndex((c) => c[0] === 17_000)].value as AbortSignal;
      expect(ai.signals).toEqual([deadline]);
    });

    it('no key (null client): scans as before, logs once without values, nothing stored', async () => {
      const { deps } = mk();
      const u = await mkUser(db);
      const a = await newPod(u.id);
      const b = await newPod(u.id);
      const s = await runScan(deps, { fetch: site([a.name, b.name]), ai: null });
      expect(s).toMatchObject({ scanned: 2, healthy: 2, aiChecked: 0, aiSkipped: 2 });
      const logs = vi.mocked(console.error).mock.calls.map((c) => c.join(' ')).filter((l) => l.includes('AI'));
      expect(logs).toEqual(['AI page check is off (no key): new pods were only scanned']);
    });

    it('cap reached: no call, skipped', async () => {
      const { deps } = mk();
      const u = await mkUser(db);
      const p = await newPod(u.id);
      await db.insert(aiUsage).values({ month: '2027-03', costMicroUsd: 10_000_000 });
      const ai = fakeAi(PHISH);
      expect(await runScan(deps, { fetch: site([p.name]), ai: ai.client })).toMatchObject({ aiChecked: 0, aiSkipped: 1 });
      expect(ai.pages).toEqual([]);
    });

    it('a model failure does not fail the scan: the pod stays healthy, counted as skipped', async () => {
      const { deps } = mk();
      const u = await mkUser(db);
      const p = await newPod(u.id);
      const client: AiClient = { messages: { create: async () => { throw new TypeError('boom'); } } };
      expect(await runScan(deps, { fetch: site([p.name]), ai: client })).toMatchObject({ healthy: 1, failed: 0, aiSkipped: 1 });
      expect((await podById(db, p.id)).status).toBe('active');
    });

    it('eligibility: first week, then every 20 hours, and again after a retarget', () => {
      const at = (h: number) => new Date(NOW.getTime() - h * HOUR);
      const check = (h: number) => ({ at: at(h).toISOString(), verdict: 'clean' as const, reason: 'ok', url: 'https://x/' });
      expect(aiEligible({ pointedAt: at(24 * 8), retargetedAt: null, aiCheck: null }, NOW)).toBe(false);
      expect(aiEligible({ pointedAt: null, retargetedAt: null, aiCheck: null }, NOW)).toBe(false);
      expect(aiEligible({ pointedAt: at(48), retargetedAt: null, aiCheck: null }, NOW)).toBe(true);
      expect(aiEligible({ pointedAt: at(48), retargetedAt: null, aiCheck: check(10) }, NOW)).toBe(false);
      expect(aiEligible({ pointedAt: at(48), retargetedAt: null, aiCheck: check(21) }, NOW)).toBe(true);
      expect(aiEligible({ pointedAt: at(24 * 30), retargetedAt: at(1), aiCheck: check(2) }, NOW)).toBe(true);
    });
  });

  it('the summary includes the AI counts, numbers only', async () => {
    const { deps } = mk();
    expect(await runScan(deps, { fetch: network({}).impl, ai: null })).toMatchObject({ aiChecked: 0, aiFlagged: 0, aiSkipped: 0 });
  });
});
