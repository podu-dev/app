import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '../helpers/db';
import type { Db } from '@/db/client';
import { auditLog, cronRuns, deskOutbox, dnsRecords, mxRequests, nameRequests, nsRequests, sharedTxt, sharedTxtSync } from '@/db/schema';
import { loadHealth } from '@/lib/admin/health';
import { loadOverview, pendingCounts, podStateCounts, recentActivity, userCounts, waitingForReview } from '@/lib/admin/overview';
import { getReportDetail, listReportsPage, reportQuery } from '@/lib/admin/reports';
import { dnsProblems, journalQuery, listJournal, sharedSets } from '@/lib/admin/dns-ops';
import { dismissReport, takedown } from '@/lib/admin/moderation';
import { ADMIN, DAY, NOW, daysAgo, makeDeps, mkLivePod, mkPod, mkReport, mkUser } from './helpers';
import { truncateCascade } from '../helpers/admins';

let db: Db;
beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(async () => {
  await truncateCascade(db, ['users', 'pods', 'ns_requests', 'mx_requests', 'name_requests', 'abuse_reports', 'audit_log', 'desk_outbox', 'dns_records', 'shared_txt', 'shared_txt_sync', 'cron_runs']);
});
afterEach(() => vi.unstubAllEnvs());

const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);

describe('overview loaders', () => {
  it('pendingCounts: open reports and requests of each kind with the oldest; decided ones are not counted', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id);
    const q = await mkPod(db, u.id);
    await mkReport(db, p.name, { createdAt: hoursAgo(6) });
    await mkReport(db, p.name, { createdAt: hoursAgo(2) });
    await mkReport(db, p.name, { status: 'dismissed', createdAt: hoursAgo(50) });
    await db.insert(nsRequests).values({ podId: p.id, nameservers: ['ns1.example.net'], reason: 'r', createdAt: hoursAgo(3) });
    await db.insert(mxRequests).values({ podId: q.id, mailServers: [{ priority: 10, host: 'mx.example.net' }], provider: 'Zoho', reason: 'r', createdAt: hoursAgo(4) });
    await db.insert(nameRequests).values({ name: 'ali', userId: u.id, reason: 'r', status: 'rejected', createdAt: hoursAgo(9) });
    const c = await pendingCounts(db);
    expect(c.reports).toEqual({ open: 2, oldestAt: hoursAgo(6).toISOString() });
    expect(c.ns).toEqual({ open: 1, oldestAt: hoursAgo(3).toISOString() });
    expect(c.mx).toEqual({ open: 1, oldestAt: hoursAgo(4).toISOString() });
    expect(c.names).toEqual({ open: 0, oldestAt: null });
  });

  it('podStateCounts: lifecycle states through podState (permanent DNS error → needs attention; failed reach → not reaching)', async () => {
    const u = await mkUser(db);
    await mkPod(db, u.id);
    await mkPod(db, u.id, { status: 'active', lastScan: { at: NOW.toISOString(), safe_browsing: false, resolves: true, reaches: false } });
    await mkPod(db, u.id, { status: 'pending' });
    await mkPod(db, u.id, { status: 'pending', dnsError: 'permanent: refused' });
    await mkPod(db, u.id, { status: 'pending', dnsError: 'timeout' });
    await mkPod(db, u.id, { status: 'reserved', host: null, records: {}, reservedUntil: new Date(NOW.getTime() + 5 * DAY) });
    await mkPod(db, u.id, { status: 'suspended', dnsError: 'permanent: x' });
    await mkPod(db, u.id, { status: 'broken' });
    const r = await podStateCounts(db, NOW);
    expect(r.total).toBe(8);
    expect(Object.fromEntries(r.states.map((s) => [s.key, s.count]))).toEqual({
      live: 1, 'setting-up': 2, reserved: 1, 'needs-attention': 1, 'not-reaching': 2, suspended: 1, deleting: 0,
    });
    expect(r.states.map((s) => s.label)).toEqual(['Live', 'Setting up', 'Reserved', 'Needs attention', 'Not reaching site', 'Taken down', 'Releasing']);
  });

  it('userCounts: total and signed in during the last 7 days', async () => {
    await mkUser(db, { lastLoginAt: daysAgo(1) });
    await mkUser(db, { lastLoginAt: daysAgo(8) });
    await mkUser(db, { lastLoginAt: null });
    expect(await userCounts(db, NOW)).toEqual({ total: 3, activeWeek: 1 });
  });

  it('waitingForReview: oldest open requests of every kind, no decided ones', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id);
    await db.insert(nameRequests).values({ name: 'ali', userId: u.id, reason: 'r', createdAt: hoursAgo(40) });
    await db.insert(mxRequests).values({ podId: p.id, mailServers: [{ priority: 0, host: 'mx.example.net' }], provider: 'Microsoft 365', reason: 'r', createdAt: hoursAgo(2) });
    await db.insert(nsRequests).values({ podId: p.id, nameservers: ['ns1.example.net'], reason: 'r', status: 'approved', createdAt: hoursAgo(90) });
    expect(await waitingForReview(db)).toEqual([
      { kind: 'name', id: 1, name: 'ali', provider: null, createdAt: hoursAgo(40).toISOString() },
      { kind: 'mx', id: 1, name: p.name, provider: 'Microsoft 365', createdAt: hoursAgo(2).toISOString() },
    ]);
  });

  it('recentActivity: actor, action and pod only, newest first', async () => {
    await db.insert(auditLog).values([
      { actor: '@a', action: 'claim', podName: 'x', before: { secret: 1 }, after: { more: 2 }, createdAt: hoursAgo(2) },
      { actor: 'system', action: 'sync', podName: null, createdAt: hoursAgo(1) },
    ]);
    const r = await recentActivity(db);
    expect(r.map((x) => [x.actor, x.action, x.podName])).toEqual([['system', 'sync', null], ['@a', 'claim', 'x']]);
    expect(Object.keys(r[0]).sort()).toEqual(['action', 'actor', 'at', 'id', 'podName']);
  });

  it('loadOverview: needs-you from every source, in one object', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { status: 'pending', dnsError: 'permanent: refused' });
    await mkReport(db, p.name, { createdAt: hoursAgo(1) });
    await db.insert(cronRuns).values({ job: 'sync', lastOkAt: hoursAgo(5), lastErrorAt: hoursAgo(1), lastError: 'http_500' });
    const o = await loadOverview({ db }, NOW);
    const k = o.needs.map((n) => n.key);
    expect(k.slice(0, 2)).toEqual(['reports', 'pods']);
    expect(k).toContain('cron-sync');
    expect(k).toContain('desk-config');
    expect(o.needs.find((n) => n.key === 'pods')?.title).toBe('1 pod needs attention.');
  });
});

describe('loadHealth', () => {
  it('has the fixed shape and never carries a secret', async () => {
    const SECRETS = {
      PODU_DESK_INTAKE_SECRET: 'desk-secret-0123456789abcdefghijklmnopqrstuvwxyz',
      PODU_DESK_INTAKE_URL: 'https://desk.example.test/api/intake/podu-report',
      SPACESHIP_API_SECRET: 'spaceship-secret-abcdef',
      MAIL_TOKEN_KEY: 'mail-key-should-not-appear',
      DATABASE_URL: 'postgres://user:dbpass-should-not-appear@db.example.test/db',
    };
    for (const [k, v] of Object.entries(SECRETS)) vi.stubEnv(k, v);
    vi.stubEnv('DNS_PROVIDER', 'fake');
    vi.stubEnv('DNS_DRY_RUN', '1');
    await db.insert(cronRuns).values({ job: 'backup', lastOkAt: hoursAgo(3), lastSummary: { ok: true, status: 'complete', day: '2027-03-01' } });
    const h = await loadHealth({ db }, NOW);
    expect(Object.keys(h).sort()).toEqual(['backup', 'cron', 'db', 'desk', 'dns', 'mail', 'oneDrive']);
    expect(h.oneDrive).toEqual({ tone: 'warn', text: 'OneDrive backup: off (mail is not connected).' });
    expect(h.db.ok).toBe(true);
    expect(h.dns).toEqual({ provider: 'fake', dryRun: true });
    expect(h.backup).toEqual({ latestCopy: '2027-03-01', stale: false, last: 'complete' });
    expect(h.cron?.map((j) => j.job)).toEqual(['sync', 'scan', 'release', 'inactive', 'backup']);
    expect(Object.keys(h.desk ?? {}).sort()).toEqual(['configured', 'gaveUp', 'lastError', 'lastSentAt', 'oldestPendingAt', 'pending']);
    const text = JSON.stringify(h);
    for (const v of Object.values(SECRETS)) expect(text).not.toContain(v);
    expect(text).not.toContain('dbpass');
  });

  it('a database that does not answer shows as down, never throws', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken = { execute: async () => { throw new Error('connect failed: password=xyz'); }, select: () => { throw new Error('down'); } } as unknown as Db;
    const h = await loadHealth({ db: broken }, NOW);
    expect(h.db).toEqual({ ok: false, ms: null });
    expect(h.cron).toBeNull();
    expect(h.desk).toBeNull();
  });
});

describe('reports list and detail', () => {
  it('reportQuery: defaults and bounds', () => {
    expect(reportQuery({})).toEqual({ status: 'open', sort: 'received', dir: 'desc', page: 1 });
    expect(reportQuery({ status: 'all', sort: 'pod', dir: 'asc', page: '3' })).toEqual({ status: 'all', sort: 'pod', dir: 'asc', page: 3 });
    expect(reportQuery({ status: 'x', sort: 'drop table', dir: 'up', page: '-1' })).toEqual({ status: 'open', sort: 'received', dir: 'desc', page: 1 });
  });

  it('filters by status, sorts, pages, and counts each status', async () => {
    const u = await mkUser(db);
    const a = await mkPod(db, u.id, { name: 'aaa' });
    for (let i = 0; i < 3; i++) await mkReport(db, a.name, { createdAt: hoursAgo(i + 1) });
    await mkReport(db, 'zzz', { createdAt: hoursAgo(10) });
    await mkReport(db, 'mmm', { status: 'dismissed', createdAt: hoursAgo(20) });
    const p1 = await listReportsPage({ db }, reportQuery({}), 2);
    expect(p1.total).toBe(4);
    expect(p1.counts).toEqual({ open: 4, actioned: 0, dismissed: 1 });
    expect(p1.rows.map((r) => r.createdAt)).toEqual([hoursAgo(1).toISOString(), hoursAgo(2).toISOString()]);
    expect(p1.rows[0]).toMatchObject({ podName: 'aaa', podStatus: 'active', owner: u.login });
    const p2 = await listReportsPage({ db }, reportQuery({ page: '2' }), 2);
    expect(p2.rows.map((r) => r.createdAt)).toEqual([hoursAgo(3).toISOString(), hoursAgo(10).toISOString()]);
    expect(p2.rows[1]).toMatchObject({ podName: 'zzz', podStatus: null, owner: null });
    const byPod = await listReportsPage({ db }, reportQuery({ status: 'all', sort: 'pod', dir: 'desc' }));
    expect(byPod.rows.map((r) => r.podName)).toEqual(['zzz', 'mmm', 'aaa', 'aaa', 'aaa']);
    expect((await listReportsPage({ db }, reportQuery({ status: 'dismissed' }))).rows.map((r) => r.podName)).toEqual(['mmm']);
  });

  it('detail: report, pod state, other reports, desk rows; after a decision the status row is queued', async () => {
    const deps = makeDeps(db);
    const u = await mkUser(db);
    const p = await mkLivePod(deps, u.id);
    const r = await mkReport(db, p.name, { reporterEmail: 'reporter@example.com' });
    await mkReport(db, p.name, { status: 'dismissed' });
    const before = await getReportDetail({ db }, r.id, NOW);
    expect(before?.report).toMatchObject({ id: r.id, reporterEmail: 'reporter@example.com', status: 'open' });
    expect(before?.pod).toMatchObject({ name: p.name, status: 'active', owner: u.login, ownerBanned: false, state: { key: 'live' } });
    expect(before?.others).toEqual({ open: 0, total: 1 });
    expect(before?.desk).toEqual([]);

    // Intake not configured: the rows stay queued.
    expect(await dismissReport(deps, ADMIN, r.id, 'Not abuse')).toEqual({ ok: true });
    const after = await getReportDetail({ db }, r.id, NOW);
    expect(after?.report.status).toBe('dismissed');
    expect(after?.desk.map((d) => [d.kind, d.decision, d.delivery, d.lastError])).toEqual([
      ['report', null, 'queued', 'not_configured'],
      ['status', 'dismissed', 'queued', 'not_configured'],
    ]);
    expect(await getReportDetail({ db }, 999_999, NOW)).toBeNull();
  });

  it('detail: a sent row and a given-up row', async () => {
    const r = await mkReport(db, 'nopod');
    await db.insert(deskOutbox).values([
      { reportId: r.id, kind: 'report', body: {}, sentAt: hoursAgo(1), attempts: 1 },
      { reportId: r.id, kind: 'status', body: { decision: 'taken_down' }, gaveUpAt: hoursAgo(1), attempts: 3, lastError: 'http_503' },
    ]);
    const d = await getReportDetail({ db }, r.id, NOW);
    expect(d?.pod).toBeNull();
    expect(d?.desk.map((x) => [x.kind, x.delivery, x.nextAttemptAt])).toEqual([['report', 'sent', null], ['status', 'gave_up', null]]);
  });

  it('a takedown actions the report and queues taken_down', async () => {
    const deps = makeDeps(db);
    const u = await mkUser(db);
    const p = await mkLivePod(deps, u.id);
    const r = await mkReport(db, p.name);
    expect(await takedown(deps, ADMIN, { reportId: r.id, note: 'Phishing page', ban: false })).toEqual({ ok: true });
    const d = await getReportDetail({ db }, r.id, NOW);
    expect(d?.pod?.state.key).toBe('suspended');
    expect(d?.desk.find((x) => x.kind === 'status')).toMatchObject({ decision: 'taken_down', delivery: 'queued' });
  });
});

describe('DNS and journal loaders', () => {
  it('dnsProblems: permanent first, prefix stripped, re-sync only where the API allows it', async () => {
    const u = await mkUser(db);
    await mkPod(db, u.id, { name: 'retry1', status: 'pending', dnsError: 'timeout', updatedAt: hoursAgo(1) });
    await mkPod(db, u.id, { name: 'perm1', status: 'pending', dnsError: 'permanent: invalid record', updatedAt: hoursAgo(5) });
    await mkPod(db, u.id, { name: 'gone1', status: 'suspended', dnsError: 'delete failed', updatedAt: hoursAgo(2) });
    await mkPod(db, u.id, { name: 'fine1' });
    const r = await dnsProblems({ db }, NOW);
    expect(r.map((x) => [x.name, x.kind, x.error, x.canResync, x.state.key])).toEqual([
      ['perm1', 'permanent', 'invalid record', true, 'needs-attention'],
      ['retry1', 'retrying', 'timeout', true, 'setting-up'],
      ['gone1', 'retrying', 'delete failed', false, 'suspended'],
    ]);
  });

  it('journalQuery and listJournal: search name, value or pod; type filter; pages; a gone pod shows no name', async () => {
    expect(journalQuery({ q: '  x'.padEnd(300, 'y'), type: 'SOA', page: '0' })).toEqual({ q: 'x'.padEnd(100, 'y'), type: '', page: 1 });
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { name: 'alice' });
    await db.insert(dnsRecords).values([
      { podId: p.id, type: 'CNAME', name: 'alice', value: 'cname.vercel-dns.com', writtenAt: hoursAgo(3) },
      { podId: p.id, type: 'TXT', name: '_vercel', value: 'vc-domain-verify=alice.podu.dev,1', writtenAt: hoursAgo(2) },
      { podId: 4242, type: 'A', name: 'old', value: '203.0.113.7', writtenAt: hoursAgo(1) },
    ]);
    const all = await listJournal({ db }, journalQuery({}));
    expect(all.total).toBe(3);
    expect(all.rows.map((r) => [r.type, r.name, r.podName])).toEqual([['A', 'old', null], ['TXT', '_vercel', 'alice'], ['CNAME', 'alice', 'alice']]);
    expect((await listJournal({ db }, journalQuery({ q: 'ALICE' }))).total).toBe(2);
    expect((await listJournal({ db }, journalQuery({ q: '203.0.113' }))).rows.map((r) => r.name)).toEqual(['old']);
    expect((await listJournal({ db }, journalQuery({ type: 'TXT' }))).rows.map((r) => r.name)).toEqual(['_vercel']);
    expect((await listJournal({ db }, journalQuery({ q: '%' }))).total).toBe(0);
    const page2 = await listJournal({ db }, journalQuery({ page: '2' }), 2);
    expect(page2).toMatchObject({ total: 3, rows: [expect.objectContaining({ name: 'alice' })] });
  });

  it('sharedSets: values, versions and state', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id);
    await db.insert(sharedTxt).values({ podId: p.id, label: '_vercel', value: 'vc-domain-verify=x.podu.dev,1', expiresAt: new Date(NOW.getTime() + DAY) });
    await db.insert(sharedTxtSync).values({ label: '_vercel', version: 3, appliedVersion: 2 });
    expect(await sharedSets({ db }, NOW)).toEqual([{ label: '_vercel', values: 1, version: 3, appliedVersion: 2, state: 'waiting', leaseUntil: null, alertedAt: null }]);
    await db.update(sharedTxtSync).set({ appliedVersion: 3 });
    expect((await sharedSets({ db }, NOW))[0].state).toBe('in_sync');
    await db.update(sharedTxtSync).set({ leaseUntil: new Date(NOW.getTime() + 60_000) });
    expect((await sharedSets({ db }, NOW))[0]).toMatchObject({ state: 'writing', leaseUntil: new Date(NOW.getTime() + 60_000).toISOString() });
  });
});

