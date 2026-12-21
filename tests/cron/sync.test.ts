import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { auditLog, dnsRecords, pods } from '@/db/schema';
import { driftDue, runSync, syncBudgetFromEnv } from '@/lib/cron/sync';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { DbJournal, type JournalRow } from '@/lib/dns/journal';
import { SpaceshipDnsProvider, type SpaceshipConfig } from '@/lib/dns/spaceship';
import { DnsError, type DnsProvider } from '@/lib/dns/types';
import { RecordingMailer } from '@/lib/mail/types';
import type { Deps } from '@/lib/pods/service';
import { toRecordSets } from '@/lib/pods/records';
import { createTestDb } from '../helpers/db';
import { daysAgo, mkPod, mkUser, NOW, podById } from './helpers';
import { A, CNAME, spaceshipServer, TXT, type Item } from './spaceship-server';

const cfg: SpaceshipConfig = { apiKey: 'k', apiSecret: 's', domain: 'podu.dev', baseUrl: 'https://spaceship.test/api/v1', dryRun: false };
const clock = () => NOW;
const PERSONAL = /@|example\.com|user\d|pod\d+x/;

let db: Db;
beforeEach(async () => {
  db = await createTestDb();
  process.env.MAIL_ADMIN_TO = 'owner-admin@example.org';
  for (const m of ['error', 'warn', 'info'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => {
  delete process.env.MAIL_ADMIN_TO;
  delete process.env.SYNC_REQUEST_BUDGET;
  vi.restoreAllMocks();
});

const fakeDeps = (dns: DnsProvider = new FakeDnsProvider()) => {
  const mailer = new RecordingMailer();
  return { dns, mailer, deps: { db, dns, mailer, now: clock } as Deps };
};
/** A Spaceship provider over the in-memory API, on the test database's journal. */
const spaceship = (zone: Item[] = []) => {
  const server = spaceshipServer(zone);
  const dns = new SpaceshipDnsProvider(cfg, new DbJournal(db, { clock }), server.impl, { clock });
  return { server, ...fakeDeps(dns), dns };
};
/** Journal rows written a day ago (outside the sync's re-assert grace). */
const journalOld = (rows: JournalRow[]) => new DbJournal(db, { clock: () => daysAgo(1) }).record(rows);
const journalRows = async () => (await db.select().from(dnsRecords)).map((r) => `${r.podId} ${r.type} ${r.name} ${r.value}`).sort();

describe('runSync: permanent refusals are not retried', () => {
  it('a non-retryable failure is stored as "permanent: …"; the next run skips the pod and counts it', async () => {
    const dns = new FakeDnsProvider();
    const { deps } = fakeDeps(dns);
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { status: 'pending' });
    dns.failAfterWrites(0, false);
    const first = await runSync(deps, {});
    expect(first.pending).toEqual({ tried: 1, active: 0, failed: 1, skipped: 0, permanent: 0 });
    expect(await podById(db, p.id)).toMatchObject({ status: 'pending', dnsError: 'permanent: Simulated partial DNS failure' });

    const calls = dns.calls.length;
    const second = await runSync(deps, {});
    expect(second.pending).toEqual({ tried: 0, active: 0, failed: 0, skipped: 0, permanent: 1 });
    expect(dns.calls.length).toBe(calls);
    expect((await podById(db, p.id)).status).toBe('pending');
  });

  it('permanent pods do not use up the batch: a retryable pending pod behind them is still tried', async () => {
    const dns = new FakeDnsProvider();
    const { deps } = fakeDeps(dns);
    const u = await mkUser(db);
    for (let i = 0; i < 30; i++) await mkPod(db, u.id, { status: 'pending', dnsError: 'permanent: Name is held by another pod', updatedAt: daysAgo(5) });
    const ok = await mkPod(db, u.id, { status: 'pending', dnsError: 'Simulated DNS failure', updatedAt: daysAgo(1) });
    const s = await runSync(deps, {});
    expect(s.pending).toEqual({ tried: 1, active: 1, failed: 0, skipped: 0, permanent: 30 });
    expect((await podById(db, ok.id)).status).toBe('active');
  });
});

describe('runSync: pending and deleting pods (fake provider)', () => {
  it('retries pending pods (→ active, dns_error cleared, dns_synced_at set) and keeps failures pending with dns_error', async () => {
    const { dns, deps } = fakeDeps(new FakeDnsProvider());
    const u = await mkUser(db);
    const ok = await mkPod(db, u.id, { status: 'pending', dnsError: 'DNS dry run: not applied', updatedAt: daysAgo(2) });
    const bad = await mkPod(db, u.id, { status: 'pending', updatedAt: daysAgo(1) });
    (dns as FakeDnsProvider).failNext(0);
    // The second apply fails (oldest updated first: `ok` goes first).
    const orig = dns.applyPod.bind(dns);
    vi.spyOn(dns, 'applyPod').mockImplementation(async (id, name, sets) => {
      if (id === bad.id) throw new DnsError('Simulated DNS failure', true);
      return orig(id, name, sets);
    });
    const s = await runSync(deps, {});
    expect(s.pending).toEqual({ tried: 2, active: 1, failed: 1, skipped: 0, permanent: 0 });
    const a = await podById(db, ok.id);
    expect(a).toMatchObject({ status: 'active', dnsError: null });
    expect(a.dnsSyncedAt).toEqual(NOW);
    expect(await podById(db, bad.id)).toMatchObject({ status: 'pending', dnsError: 'Simulated DNS failure' });
    expect((dns as FakeDnsProvider).sets.map((x) => x.podId)).toEqual([ok.id]);
  });

  it('finishes deleting pods (DNS gone, row removed), keeps a failed one deleting with dns_error, never touches suspended', async () => {
    const dns = new FakeDnsProvider();
    const { deps } = fakeDeps(dns);
    const u = await mkUser(db);
    const del = await mkPod(db, u.id, { status: 'deleting' });
    const stuck = await mkPod(db, u.id, { status: 'deleting', updatedAt: daysAgo(1) });
    const sus = await mkPod(db, u.id, { status: 'suspended' });
    for (const p of [del, stuck, sus]) await dns.applyPod(p.id, p.name, toRecordSets(p.name, p.records));
    const orig = dns.deletePod.bind(dns);
    vi.spyOn(dns, 'deletePod').mockImplementation(async (id) => {
      if (id === stuck.id) throw new DnsError('Simulated DNS failure', true);
      return orig(id);
    });
    const applied = vi.spyOn(dns, 'applyPod');
    const s = await runSync(deps, {});
    expect(s.deleting).toEqual({ tried: 2, done: 1, failed: 1 });
    expect(await podById(db, del.id)).toBeUndefined();
    expect(await podById(db, stuck.id)).toMatchObject({ status: 'deleting', dnsError: 'Simulated DNS failure' });
    expect(await podById(db, sus.id)).toMatchObject({ status: 'suspended' });
    expect(dns.sets.map((x) => x.podId).sort()).toEqual([stuck.id, sus.id].sort());
    expect(applied).not.toHaveBeenCalled();
  });

  it('takes at most 25 pending pods per run, oldest updated first', async () => {
    const { deps } = fakeDeps();
    const u = await mkUser(db);
    const made = [];
    for (let i = 0; i < 27; i++) made.push(await mkPod(db, u.id, { status: 'pending', updatedAt: daysAgo(100 - i) }));
    const s = await runSync(deps, {});
    expect(s.pending.tried).toBe(25);
    const left = (await db.select().from(pods).where(eq(pods.status, 'pending'))).map((p) => p.id).sort();
    expect(left).toEqual([made[25].id, made[26].id].sort());
  });

  it('never settles a stale retry: an owner edit during the apply wins (records compared)', async () => {
    const dns = new FakeDnsProvider();
    const { deps } = fakeDeps(dns);
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { status: 'pending' });
    const orig = dns.applyPod.bind(dns);
    vi.spyOn(dns, 'applyPod').mockImplementation(async (id, name, sets) => {
      await orig(id, name, sets);
      await db.update(pods).set({ records: { '@': { CNAME: 'new.netlify.app' } } }).where(eq(pods.id, id));
    });
    const s = await runSync(deps, {});
    expect(s.pending).toEqual({ tried: 1, active: 0, failed: 0, skipped: 1, permanent: 0 });
    expect((await podById(db, p.id)).status).toBe('pending');
  });

  it('a pod suspended during the retry gets its fresh DNS removed again', async () => {
    const dns = new FakeDnsProvider();
    const { deps } = fakeDeps(dns);
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { status: 'pending' });
    const orig = dns.applyPod.bind(dns);
    vi.spyOn(dns, 'applyPod').mockImplementation(async (id, name, sets) => {
      await orig(id, name, sets);
      await db.update(pods).set({ status: 'suspended' }).where(eq(pods.id, id));
    });
    await runSync(deps, {});
    expect((await podById(db, p.id)).status).toBe('suspended');
    expect(dns.sets).toEqual([]);
  });

  it('drift is skipped for a provider without a zone listing; the DB is pinged; a second run changes nothing', async () => {
    const dns = new FakeDnsProvider();
    const { deps, mailer } = fakeDeps(dns);
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { status: 'pending' });
    const first = await runSync(deps, { drift: true });
    expect(first).toMatchObject({ ok: true, db: 'ok', drift: 'skipped' });
    // The never-live pending pod went live: its owner gets "pod live" once; the second run sends nothing.
    expect(mailer.sent.map((m) => [m.to, m.subject])).toEqual([[u.email, `${p.name}.podu.dev is live`]]);
    mailer.sent = [];
    const before = JSON.stringify(await db.select().from(pods));
    const calls = dns.calls.length;
    const second = await runSync(deps, { drift: true });
    expect(second.pending).toEqual({ tried: 0, active: 0, failed: 0, skipped: 0, permanent: 0 });
    expect(second.deleting).toEqual({ tried: 0, done: 0, failed: 0 });
    expect(JSON.stringify(await db.select().from(pods))).toBe(before);
    // Only the hourly reconcile of the shared verification set (`_vercel`) calls DNS again, and it changes nothing.
    expect(dns.calls.slice(calls).every((c) => c.startsWith('applyShared:'))).toBe(true);
    expect(dns.sharedValues('_vercel')).toEqual([]);
    expect(mailer.sent).toEqual([]);
    expect(JSON.stringify(first)).not.toMatch(PERSONAL);
  });

  it('drift is not due unless asked', async () => {
    const { deps } = fakeDeps();
    expect((await runSync(deps, {})).drift).toBe('not-due');
  });
});

describe('runSync: request budget (Spaceship)', () => {
  it('stops starting new pods once the provider request count reaches the budget', async () => {
    const { deps, server } = spaceship();
    const u = await mkUser(db);
    const ps = [];
    for (let i = 0; i < 3; i++) ps.push(await mkPod(db, u.id, { status: 'pending', updatedAt: daysAgo(10 - i) }));
    await mkPod(db, u.id, { status: 'deleting' });
    // Each apply costs one GET and one PUT: 0 < 3 starts pod 1, 2 < 3 starts pod 2, 4 >= 3 stops.
    const s = await runSync(deps, { budget: 3, drift: true });
    expect(s.pending.tried).toBe(2);
    expect(s).toMatchObject({ budget: 3, budgetReached: true, requests: 4, drift: 'budget' });
    expect(s.deleting.tried).toBe(0);
    expect((await podById(db, ps[2].id)).status).toBe('pending');
    expect(server.calls).toHaveLength(4);
  });

  it('counts only this run\'s requests (the provider instance is reused across runs)', async () => {
    const { deps } = spaceship();
    const u = await mkUser(db);
    await mkPod(db, u.id, { status: 'pending' });
    await runSync(deps, { budget: 2 });
    const p2 = await mkPod(db, u.id, { status: 'pending' });
    const s = await runSync(deps, { budget: 2 });
    expect(s.pending.active).toBe(1);
    expect((await podById(db, p2.id)).status).toBe('active');
  });

  it('stops starting new pods after the time budget', async () => {
    const { deps } = fakeDeps();
    const u = await mkUser(db);
    for (let i = 0; i < 3; i++) await mkPod(db, u.id, { status: 'pending' });
    let t = 0;
    const s = await runSync(deps, { budgetMs: 1000, elapsedMs: () => (t += 600) });
    expect(s).toMatchObject({ timeUp: true, budgetReached: false });
    expect(s.pending.tried).toBe(1);
  });

  it('SYNC_REQUEST_BUDGET: default 90, a positive integer is used, anything else falls back to 90', () => {
    expect(syncBudgetFromEnv()).toBe(90);
    process.env.SYNC_REQUEST_BUDGET = '40';
    expect(syncBudgetFromEnv()).toBe(40);
    for (const bad of ['0', '-3', 'abc', '1.5', '']) {
      process.env.SYNC_REQUEST_BUDGET = bad;
      expect(syncBudgetFromEnv()).toBe(90);
    }
  });
});

describe('runSync: journal drift (Spaceship)', () => {
  it('deletes stale journaled records, drops dead journal rows, re-applies missing records, reports foreign, never touches platform records', async () => {
    const u = await mkUser(db);
    const ok = await mkPod(db, u.id, { status: 'active', records: { '@': { CNAME: 'ok.vercel.app' } } });
    const missing = await mkPod(db, u.id, { status: 'active', records: { '@': { CNAME: 'missing.vercel.app' } } });
    const sus = await mkPod(db, u.id, { status: 'suspended', records: { '@': { CNAME: 'bad.example.net' } } });
    const { deps, server, mailer } = spaceship([
      CNAME(ok.name, 'ok.vercel.app'),
      CNAME('gone-pod', 'old.vercel.app'),
      CNAME(sus.name, 'bad.example.net'),
      A(`x.${ok.name}`, '203.0.113.7'), // foreign: in a pod's scope, unjournaled
      CNAME('www', 'site.pages.dev'), // platform
      TXT('@', 'v=spf1 -all'), // apex
    ]);
    await journalOld([
      { podId: ok.id, type: 'CNAME', name: ok.name, value: 'ok.vercel.app' },
      { podId: ok.id, type: 'TXT', name: `_v.${ok.name}`, value: 'stale' }, // record gone, not desired → dropped
      { podId: 99999, type: 'CNAME', name: 'gone-pod', value: 'old.vercel.app' }, // pod gone → deleted
      { podId: sus.id, type: 'CNAME', name: sus.name, value: 'bad.example.net' }, // suspended leftover → deleted
    ]);
    const s = await runSync(deps, { drift: true });
    expect(s.drift).toEqual({ capped: false, deleted: 2, dropped: 1, reapplied: 1, reapplyFailed: 0, foreign: 1 });
    const del = server.writes().filter((c) => c.method === 'DELETE');
    expect(del).toHaveLength(1);
    expect((del[0].body as Item[]).map((i) => i.name).sort()).toEqual(['gone-pod', sus.name].sort());
    expect(server.zone.map((z) => `${z.type} ${z.name}`).sort()).toEqual(
      [`CNAME ${ok.name}`, `CNAME ${missing.name}`, `A x.${ok.name}`, 'CNAME www', 'TXT @'].sort(),
    );
    expect(await journalRows()).toEqual(
      [`${ok.id} CNAME ${ok.name} ok.vercel.app`, `${missing.id} CNAME ${missing.name} missing.vercel.app`].sort(),
    );
    expect((await podById(db, missing.id)).dnsSyncedAt).toEqual(NOW);
    expect(mailer.sent).toEqual([]);
    expect(JSON.stringify(s)).not.toMatch(PERSONAL);

    // Idempotent: a second run lists the zone and changes nothing.
    const writes = server.writes().length;
    const again = await runSync(deps, { drift: true });
    expect(again.drift).toEqual({ capped: false, deleted: 0, dropped: 0, reapplied: 0, reapplyFailed: 0, foreign: 1 });
    expect(server.writes().length).toBe(writes);
  });

  it('reads the zone before the journal', async () => {
    const { deps, server } = spaceship();
    const order: string[] = [];
    const journal = new DbJournal(db);
    vi.spyOn(journal, 'all').mockImplementation(async () => {
      order.push(`journal after ${server.calls.length} calls`);
      return [];
    });
    await runSync(deps, { drift: true, journal });
    expect(order).toEqual(['journal after 1 calls']);
  });

  it('over the cap: deletes nothing, writes one sync_cap audit row and mails the admin once', async () => {
    const zone: Item[] = [];
    const rows: JournalRow[] = [];
    for (let i = 0; i < 21; i++) {
      zone.push(CNAME(`gone${i}`, 'old.vercel.app'));
      rows.push({ podId: 90000 + i, type: 'CNAME', name: `gone${i}`, value: 'old.vercel.app' });
    }
    const { deps, server, mailer } = spaceship(zone);
    await journalOld(rows);
    const s = await runSync(deps, { drift: true });
    expect(s.drift).toMatchObject({ capped: true, deletes: 21, drops: 0 });
    expect(server.writes()).toEqual([]);
    expect(await journalRows()).toHaveLength(21);
    const audits = await db.select().from(auditLog).where(eq(auditLog.action, 'sync_cap'));
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actor: 'system', userId: null, podName: null, after: { deletes: 21, drops: 0 } });
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]).toMatchObject({ to: 'owner-admin@example.org', subject: 'DNS sync stopped at the deletion cap' });
    expect(mailer.sent[0].text).toContain('Records to delete: 21');
  });

  it('exactly 20 deletes run (the cap is inclusive)', async () => {
    const zone: Item[] = [];
    const rows: JournalRow[] = [];
    for (let i = 0; i < 20; i++) {
      zone.push(CNAME(`gone${i}`, 'old.vercel.app'));
      rows.push({ podId: 90000 + i, type: 'CNAME', name: `gone${i}`, value: 'old.vercel.app' });
    }
    const { deps, server } = spaceship(zone);
    await journalOld(rows);
    const s = await runSync(deps, { drift: true });
    expect(s.drift).toMatchObject({ capped: false, deleted: 20 });
    expect(server.zone).toEqual([]);
  });

  it('an empty listing with a non-empty journal is the capped anomaly: nothing dropped', async () => {
    const { deps, server, mailer } = spaceship([]);
    await journalOld([{ podId: 90001, type: 'CNAME', name: 'gone', value: 'old.vercel.app' }]);
    const s = await runSync(deps, { drift: true });
    expect(s.drift).toMatchObject({ capped: true, deletes: 0, drops: 1 });
    expect(await journalRows()).toHaveLength(1);
    expect(server.writes()).toEqual([]);
    expect(mailer.sent).toHaveLength(1);
  });
});

describe('driftDue', () => {
  it('?drift=1, or the first five minutes of an hour (UTC)', () => {
    const u = (q = '') => new URL(`https://www.podu.dev/api/cron/sync${q}`);
    expect(driftDue(u('?drift=1'), new Date('2027-01-01T10:30:00Z'))).toBe(true);
    expect(driftDue(u(), new Date('2027-01-01T10:04:59Z'))).toBe(true);
    expect(driftDue(u(), new Date('2027-01-01T10:05:00Z'))).toBe(false);
    expect(driftDue(u('?drift=0'), new Date('2027-01-01T10:30:00Z'))).toBe(false);
  });
});
