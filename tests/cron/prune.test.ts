import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { abuseReports, admins, aiUsage, auditLog, mxRequests, nameRequests, nsRequests, pods, rateLimits, users } from '@/db/schema';
import { KEEP_DAYS, prune, RATE_LIMIT_HOURS, USER_IDLE_MONTHS } from '@/lib/cron/prune';
import { FakeDnsProvider } from '@/lib/dns/fake';
import type { Deps } from '@/lib/pods/service';
import { addAdminRow } from '../helpers/admins';
import { createTestDb } from '../helpers/db';
import { CNAME_RECORDS, DAY, daysAgo, mkPod, mkUser, NOW } from './helpers';

const HOUR = 3_600_000;
const MS = 1;
const monthsAgo = (m: number, extraDays = 0) => {
  const d = new Date(NOW);
  d.setUTCMonth(d.getUTCMonth() - m);
  return new Date(d.getTime() - extraDays * DAY);
};
/** Just past the retention cutoff, and just inside it. */
const expired = new Date(NOW.getTime() - KEEP_DAYS * DAY - MS);
const kept = new Date(NOW.getTime() - KEEP_DAYS * DAY + MS);
let db: Db;
let deps: Deps;
beforeEach(async () => {
  db = await createTestDb();
  deps = { db, dns: new FakeDnsProvider(), now: () => NOW };
});
afterEach(() => {
  delete process.env.ADMIN_GITHUB_IDS;
});

const audit = (createdAt: Date) => ({ actor: 'system', action: 'scan', createdAt });
const rl = (key: string, windowStart: Date) => ({ bucket: 'check', key, windowStart, hits: 1 });
const report = (resolvedAt: Date | null, over: Partial<typeof abuseReports.$inferInsert> = {}) => ({
  podName: 'x',
  reason: 'spam',
  details: 'details here',
  status: resolvedAt ? ('dismissed' as const) : ('open' as const),
  resolvedAt,
  ...over,
});
const ZERO = { auditLog: 0, rateLimits: 0, abuseReports: 0, nsRequests: 0, mxRequests: 0, nameRequests: 0, deskOutbox: 0, users: 0, adminSessions: 0, aiUsage: 0 };

describe('prune: the agreed retention table', () => {
  it('states the periods: 30 days, 48 hours, 12 months idle', () => {
    expect(KEEP_DAYS).toBe(30);
    expect(RATE_LIMIT_HOURS).toBe(48);
    expect(USER_IDLE_MONTHS).toBe(12);
  });

  it('deletes only rows past retention, in every table, on both sides of the boundary', async () => {
    await db.insert(auditLog).values([audit(expired), audit(kept)]);
    await db.insert(rateLimits).values([rl('a', new Date(NOW.getTime() - 48 * HOUR - MS)), rl('b', new Date(NOW.getTime() - 48 * HOUR + MS))]);
    await db.insert(abuseReports).values([report(expired), report(kept), { ...report(null), createdAt: monthsAgo(30) }]);
    const owner = await mkUser(db, { lastLoginAt: daysAgo(1) });
    const pod = await mkPod(db, owner.id);
    await db.insert(nsRequests).values([
      { podId: pod.id, nameservers: ['ns1.example.net', 'ns2.example.net'], reason: 'old decided one', status: 'rejected', decidedAt: expired },
      { podId: pod.id, nameservers: ['ns1.example.net', 'ns2.example.net'], reason: 'recent decided', status: 'rejected', decidedAt: kept },
      { podId: pod.id, nameservers: ['ns1.example.net', 'ns2.example.net'], reason: 'still open one', status: 'open', createdAt: monthsAgo(20) },
    ]);
    const mail = [{ priority: 10, host: 'mail.example.net' }];
    await db.insert(mxRequests).values([
      { podId: pod.id, mailServers: mail, provider: 'Zoho Mail', reason: 'old decided one', status: 'rejected', decidedAt: expired },
      { podId: pod.id, mailServers: mail, provider: 'Zoho Mail', reason: 'recent decided', status: 'approved', decidedAt: kept },
      { podId: pod.id, mailServers: mail, provider: 'Zoho Mail', reason: 'still open one', status: 'open', createdAt: monthsAgo(20) },
    ]);
    await db.insert(nameRequests).values([
      { name: 'oldreq', userId: owner.id, reason: 'old decided one', host: 'vercel', records: CNAME_RECORDS, status: 'rejected', decidedAt: expired },
      { name: 'newreq', userId: owner.id, reason: 'recent decided', host: 'vercel', records: CNAME_RECORDS, status: 'approved', decidedAt: kept },
      { name: 'openreq', userId: owner.id, reason: 'still open one', host: 'vercel', records: CNAME_RECORDS, status: 'open', createdAt: monthsAgo(20) },
    ]);

    const counts = await prune(deps);
    expect(counts).toEqual({ auditLog: 1, rateLimits: 1, abuseReports: 1, nsRequests: 1, mxRequests: 1, nameRequests: 1, deskOutbox: 0, users: 0, adminSessions: 0, aiUsage: 0 });
    expect(await db.select().from(auditLog)).toHaveLength(1);
    expect((await db.select().from(rateLimits)).map((r) => r.key)).toEqual(['b']);
    expect(await db.select().from(abuseReports)).toHaveLength(2);
    expect((await db.select().from(nsRequests)).map((r) => r.reason).sort()).toEqual(['recent decided', 'still open one']);
    expect((await db.select().from(mxRequests)).map((r) => r.reason).sort()).toEqual(['recent decided', 'still open one']);
    expect((await db.select().from(nameRequests)).map((r) => r.name).sort()).toEqual(['newreq', 'openreq']);
    // Idempotent.
    expect(await prune(deps)).toEqual(ZERO);
  });

  it('scan history: what scans did is audit rows (gone after 30 days); a pod keeps only its latest result in last_scan', async () => {
    await db.insert(auditLog).values([
      { actor: 'system', action: 'takedown', podName: 'p', after: { reason: 'safe_browsing' }, createdAt: daysAgo(31) },
      { actor: 'system', action: 'release', podName: 'q', before: { reason: 'dangling' }, createdAt: daysAgo(29) },
    ]);
    const owner = await mkUser(db);
    const scanned = await mkPod(db, owner.id, { lastScan: { at: daysAgo(400).toISOString(), safe_browsing: false, resolves: true } });
    expect((await prune(deps)).auditLog).toBe(1);
    expect((await db.select().from(auditLog)).map((a) => a.action)).toEqual(['release']);
    // pods.last_scan is overwritten by each scan, never a history: prune leaves the pod alone.
    expect((await db.select().from(pods).where(eq(pods.id, scanned.id)))[0].lastScan).not.toBeNull();
  });

  it('closed abuse reports: kept past 30 days only while the takedown they led to is in force', async () => {
    const owner = await mkUser(db);
    await mkPod(db, owner.id, { name: 'stilldown', status: 'suspended' });
    await mkPod(db, owner.id, { name: 'restored', status: 'active' });
    await db.insert(abuseReports).values([
      report(monthsAgo(6), { podName: 'stilldown', status: 'actioned', details: 'in force' }),
      report(monthsAgo(6), { podName: 'stilldown', status: 'dismissed', details: 'dismissed one' }),
      report(monthsAgo(6), { podName: 'restored', status: 'actioned', details: 'restored since' }),
      report(monthsAgo(6), { podName: 'released', status: 'actioned', details: 'pod released' }),
      report(kept, { podName: 'restored', status: 'actioned', details: 'recent' }),
    ]);
    expect((await prune(deps)).abuseReports).toBe(3);
    expect((await db.select().from(abuseReports)).map((r) => r.details).sort()).toEqual(['in force', 'recent']);

    // The takedown ends (the pod is released): the report goes at the next run.
    await db.delete(pods).where(eq(pods.name, 'stilldown'));
    expect((await prune(deps)).abuseReports).toBe(1);
    expect((await db.select().from(abuseReports)).map((r) => r.details)).toEqual(['recent']);
  });

  it('never prunes takedown or ban state: suspended pods stay, banned users stay', async () => {
    const banned = await mkUser(db, { lastLoginAt: monthsAgo(30), bannedAt: monthsAgo(29), banReason: 'phishing' });
    const withDown = await mkUser(db, { lastLoginAt: monthsAgo(30) });
    const down = await mkPod(db, withDown.id, { status: 'suspended', updatedAt: monthsAgo(29) });
    expect((await prune(deps)).users).toBe(0);
    expect((await db.select().from(users).where(eq(users.id, banned.id)))[0]).toMatchObject({ banReason: 'phishing' });
    expect((await db.select().from(pods).where(eq(pods.id, down.id)))[0]).toMatchObject({ status: 'suspended' });
  });

  it('users: removed 12 months after the last sign-in only with no pods, no open request, not banned and not in admins', async () => {
    const gone = await mkUser(db, { lastLoginAt: monthsAgo(12, 1) });
    const neverLoggedIn = await mkUser(db, { lastLoginAt: null, createdAt: monthsAgo(13) });
    const withDecided = await mkUser(db, { lastLoginAt: monthsAgo(13) });
    await db.insert(nameRequests).values({ name: 'decided', userId: withDecided.id, reason: 'some old reason', host: 'vercel', records: CNAME_RECORDS, status: 'rejected', decidedAt: daysAgo(1) });
    const recent = await mkUser(db, { lastLoginAt: new Date(monthsAgo(12).getTime() + MS) });
    const withPod = await mkUser(db, { lastLoginAt: monthsAgo(24) });
    await mkPod(db, withPod.id, { status: 'suspended' });
    const withOpen = await mkUser(db, { lastLoginAt: monthsAgo(24) });
    await db.insert(nameRequests).values({ name: 'stillopen', userId: withOpen.id, reason: 'some old reason', host: 'vercel', records: CNAME_RECORDS, status: 'open' });
    const banned = await mkUser(db, { lastLoginAt: monthsAgo(24), bannedAt: monthsAgo(20), banReason: 'spam' });
    const admin = await mkUser(db, { lastLoginAt: monthsAgo(24) });
    await addAdminRow(db, admin.id);
    // An admin through another provider account is kept the same way.
    const gitlabAdmin = await mkUser(db, { lastLoginAt: monthsAgo(24) });
    await addAdminRow(db, gitlabAdmin.id, 'gitlab', '555');
    // The old env list means nothing any more.
    process.env.ADMIN_GITHUB_IDS = String(gone.id);

    expect((await prune(deps)).users).toBe(3);
    const left = (await db.select({ id: users.id }).from(users)).map((u) => u.id).sort();
    expect(left).toEqual([recent.id, withPod.id, withOpen.id, banned.id, admin.id, gitlabAdmin.id].sort());
    expect(await db.select({ userId: admins.userId }).from(admins).orderBy(admins.userId)).toEqual([{ userId: admin.id }, { userId: gitlabAdmin.id }].sort((a, b) => a.userId - b.userId));
    expect(left).not.toContain(gone.id);
    expect(left).not.toContain(neverLoggedIn.id);
    // The decided request went with its user (cascade).
    expect(await db.select().from(nameRequests).where(eq(nameRequests.userId, withDecided.id))).toEqual([]);
  });

  it('caps each table at one batch per run', async () => {
    await db.insert(auditLog).values(Array.from({ length: 5 }, () => audit(daysAgo(40))));
    expect((await prune(deps, { batch: 3 })).auditLog).toBe(3);
    expect(await db.select().from(auditLog)).toHaveLength(2);
  });

  it('rate_limits loops over batches within the time budget, and stops when the budget is spent', async () => {
    const old = new Date(NOW.getTime() - 72 * HOUR);
    await db.insert(rateLimits).values(Array.from({ length: 7 }, (_, i) => rl(`k${i}`, old)));
    expect((await prune(deps, { batch: 3 })).rateLimits).toBe(7);
    await db.insert(rateLimits).values(Array.from({ length: 7 }, (_, i) => rl(`j${i}`, old)));
    let t = 0;
    expect((await prune(deps, { batch: 3, budgetMs: 100, elapsedMs: () => (t += 150) })).rateLimits).toBe(3);
  });

  it('ai_usage: a month is kept 13 months, then pruned', async () => {
    // NOW is 1 March 2027: 13 months back is February 2026.
    await db.insert(aiUsage).values([{ month: '2026-01' }, { month: '2026-02' }, { month: '2027-03', calls: 2, costMicroUsd: 120 }]);
    expect((await prune(deps)).aiUsage).toBe(1);
    expect((await db.select().from(aiUsage)).map((r) => r.month).sort()).toEqual(['2026-02', '2027-03']);
  });
});
