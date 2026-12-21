import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@/db/client';
import { runInactive } from '@/lib/cron/inactive';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { RecordingMailer } from '@/lib/mail/types';
import { toRecordSets } from '@/lib/pods/records';
import type { Deps } from '@/lib/pods/service';
import { createTestDb } from '../helpers/db';
import { auditFor, daysAgo, mkPod, mkUser, NOW, podById } from './helpers';

const scan = (resolves: boolean) => ({ at: daysAgo(1).toISOString(), safe_browsing: false, resolves, reaches: false });
const PERSONAL = /@|example|user\d|pod\d+x|podu\.dev/;

let db: Db;
let dns: FakeDnsProvider;
let mailer: RecordingMailer;
let deps: Deps;
beforeEach(async () => {
  db = await createTestDb();
  dns = new FakeDnsProvider();
  mailer = new RecordingMailer();
  deps = { db, dns, mailer, now: () => NOW };
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('runInactive', () => {
  it('warns a pod broken for 90 days that still resolves, once, with the release date 14 days out', async () => {
    const u = await mkUser(db);
    const due = await mkPod(db, u.id, { status: 'broken', brokenSince: daysAgo(90), lastScan: scan(true) });
    const tooNew = await mkPod(db, u.id, { status: 'broken', brokenSince: daysAgo(89), lastScan: scan(true) });
    const unresolved = await mkPod(db, u.id, { status: 'broken', brokenSince: daysAgo(120), lastScan: scan(false) });
    const suspended = await mkPod(db, u.id, { status: 'suspended', brokenSince: daysAgo(120), lastScan: scan(true) });
    const s = await runInactive(deps);
    expect(s).toMatchObject({ warned: 1, released: 0 });
    expect((await podById(db, due.id)).inactiveWarnedAt).toEqual(NOW);
    for (const p of [tooNew, unresolved, suspended]) expect((await podById(db, p.id)).inactiveWarnedAt).toBeNull();
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0].to).toBe(u.email);
    expect(mailer.sent[0].subject).toBe(`${due.name}.podu.dev will be released on 15 March 2027`);
    expect(JSON.stringify(s)).not.toMatch(PERSONAL);

    // A second run warns nobody again.
    expect(await runInactive(deps)).toMatchObject({ warned: 0, released: 0 });
    expect(mailer.sent).toHaveLength(1);
  });

  it('releases a pod still broken 14 days after the warning; never a suspended one, never before 14 days', async () => {
    const u = await mkUser(db);
    const due = await mkPod(db, u.id, { status: 'broken', brokenSince: daysAgo(110), inactiveWarnedAt: daysAgo(14), lastScan: scan(true) });
    const early = await mkPod(db, u.id, { status: 'broken', brokenSince: daysAgo(110), inactiveWarnedAt: daysAgo(13), lastScan: scan(true) });
    const suspended = await mkPod(db, u.id, { status: 'suspended', brokenSince: daysAgo(110), inactiveWarnedAt: daysAgo(30), lastScan: scan(true) });
    for (const p of [due, early, suspended]) await dns.applyPod(p.id, p.name, toRecordSets(p.name, p.records));
    const s = await runInactive(deps);
    expect(s).toMatchObject({ warned: 0, released: 1 });
    expect(await podById(db, due.id)).toBeUndefined();
    expect(await auditFor(db, due.name)).toMatchObject([{ action: 'release', actor: 'system', before: { reason: 'inactive' } }]);
    expect(mailer.sent.map((m) => m.subject)).toEqual([`${due.name}.podu.dev has been released`]);
    expect((await podById(db, early.id)).status).toBe('broken');
    expect((await podById(db, suspended.id)).status).toBe('suspended');
    expect(dns.sets.map((x) => x.podId).sort()).toEqual([early.id, suspended.id].sort());
    expect(await runInactive(deps)).toMatchObject({ warned: 0, released: 0 });
  });

  it('a recovered pod (active) is never released even with an old warning date', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { status: 'active', inactiveWarnedAt: daysAgo(30) });
    expect(await runInactive(deps)).toMatchObject({ released: 0 });
    expect((await podById(db, p.id)).status).toBe('active');
  });

  it('stops starting releases after the time budget', async () => {
    const u = await mkUser(db);
    for (let i = 0; i < 3; i++) await mkPod(db, u.id, { status: 'broken', brokenSince: daysAgo(110), inactiveWarnedAt: daysAgo(20), lastScan: scan(true) });
    let t = 0;
    expect(await runInactive(deps, { releases: { budgetMs: 1000, elapsedMs: () => (t += 600) } })).toMatchObject({ released: 1 });
  });

  it('then prunes, and reports the prune counts', async () => {
    const s = await runInactive(deps);
    expect(s.pruned).toEqual({ auditLog: 0, rateLimits: 0, abuseReports: 0, nsRequests: 0, mxRequests: 0, nameRequests: 0, deskOutbox: 0, users: 0, adminSessions: 0, aiUsage: 0 });
  });
});
