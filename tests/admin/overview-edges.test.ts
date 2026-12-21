import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import type { Db } from '@/db/client';
import { abuseReports, auditLog, deskOutbox, nsRequests } from '@/db/schema';
import { CRON_JOBS, cronHealth } from '@/lib/admin/health';
import { loadOverview } from '@/lib/admin/overview';
import { dismissReport, takedown } from '@/lib/admin/moderation';
import { rejectNsRequest } from '@/lib/admin/requests';
import { ADMIN, NOW, makeDeps, mkLivePod, mkReport, mkUser } from './helpers';
import { truncateCascade } from '../helpers/admins';

/** Admin Overview edge cases: thresholds at their edges, Overview with the database down, reasons enforced server-side. */

let db: Db;
beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(async () => {
  await truncateCascade(db, ['users', 'pods', 'ns_requests', 'mx_requests', 'name_requests', 'abuse_reports', 'audit_log', 'desk_outbox', 'dns_records', 'cron_runs']);
});
afterEach(() => vi.restoreAllMocks());

const spec = (job: string) => CRON_JOBS.find((j) => j.job === job)!;
const run = (job: string, okAgoMs: number) => ({ job, lastStartedAt: null, lastOkAt: new Date(NOW.getTime() - okAgoMs), lastErrorAt: null, lastError: null, lastSummary: null });

describe('stale thresholds at the edge (fake clock)', () => {
  it.each(CRON_JOBS.map((j) => [j.job, j.staleAfterMs] as const))('%s: ok at exactly the limit, stale 1 ms later', (job, limit) => {
    expect(cronHealth(spec(job), run(job, limit), NOW).state).toBe('ok');
    expect(cronHealth(spec(job), run(job, limit + 1), NOW).state).toBe('stale');
  });

  it('an error older than the last good run does not count as failed', () => {
    const r = { ...run('sync', 60_000), lastErrorAt: new Date(NOW.getTime() - 120_000), lastError: 'http_500' };
    expect(cronHealth(spec('sync'), r, NOW).state).toBe('ok');
  });
});

describe('Overview with the database down', () => {
  it('loadOverview never throws: every part reads as not readable and the db problem is listed; no error text leaks', async () => {
    const logs: unknown[][] = [];
    vi.spyOn(console, 'error').mockImplementation((...a) => void logs.push(a));
    const boom = () => {
      throw new Error('connect ECONNREFUSED postgres://user:s3cretpw@db.example.com');
    };
    const broken = new Proxy({}, { get: () => boom }) as unknown as Db;
    const ov = await loadOverview({ db: broken }, NOW);
    expect(ov.pending).toBeNull();
    expect(ov.pods).toBeNull();
    expect(ov.users).toBeNull();
    expect(ov.recent).toBeNull();
    expect(ov.waiting).toBeNull();
    expect(ov.health.db.ok).toBe(false);
    const keys = ov.needs.map((n) => n.key);
    expect(keys).toEqual(expect.arrayContaining(['pending-read', 'db', 'desk-read', 'cron-read']));
    expect(JSON.stringify(ov)).not.toContain('s3cretpw');
    expect(JSON.stringify(logs)).not.toContain('s3cretpw');
  });
});

describe('reasons are enforced by the services, not only the dialog', () => {
  it('takedown, dismiss and reject refuse a blank or whitespace reason and change nothing (no audit, no desk row)', async () => {
    const deps = makeDeps(db);
    const u = await mkUser(db);
    const p = await mkLivePod(deps, u.id);
    const rep = await mkReport(db, p.name);
    const [ns] = await db.insert(nsRequests).values({ podId: p.id, nameservers: ['ns1.example.com', 'ns2.example.com'], reason: 'Own DNS' }).returning();
    const auditBefore = (await db.select().from(auditLog)).length;
    for (const note of ['', '   ', '\n\t ', 'ab']) {
      expect(await takedown(deps, ADMIN, { reportId: rep.id, note, ban: false })).toMatchObject({ ok: false, status: 400 });
      expect(await takedown(deps, ADMIN, { reportId: rep.id, note, ban: true })).toMatchObject({ ok: false, status: 400 });
      expect(await dismissReport(deps, ADMIN, rep.id, note)).toMatchObject({ ok: false, status: 400 });
      expect(await rejectNsRequest(deps, ADMIN, ns.id, note)).toMatchObject({ ok: false, status: 400 });
    }
    expect(await takedown(deps, ADMIN, { reportId: rep.id, note: 'x'.repeat(501), ban: false })).toMatchObject({ ok: false, status: 400 });
    expect((await db.select().from(abuseReports).where(eq(abuseReports.id, rep.id)))[0].status).toBe('open');
    expect((await db.select().from(nsRequests).where(eq(nsRequests.id, ns.id)))[0].status).toBe('open');
    expect((await db.select().from(auditLog)).length).toBe(auditBefore);
    expect(await db.select().from(deskOutbox).where(eq(deskOutbox.kind, 'status'))).toEqual([]);
  });

  it('a dismiss is audit-logged with the trimmed note and queues the desk status row', async () => {
    const deps = makeDeps(db);
    const u = await mkUser(db);
    const p = await mkLivePod(deps, u.id);
    const rep = await mkReport(db, p.name);
    expect(await dismissReport(deps, ADMIN, rep.id, '  Not abuse  ')).toEqual({ ok: true });
    const audit = await db.select().from(auditLog).where(eq(auditLog.action, 'report_dismiss'));
    expect(audit.at(-1)?.after).toEqual({ report: rep.id, note: 'Not abuse' });
    const status = await db.select().from(deskOutbox).where(eq(deskOutbox.kind, 'status'));
    expect(status).toHaveLength(1);
    expect(status[0]).toMatchObject({ reportId: rep.id, sentAt: null });
  });
});
