import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import type { Db } from '@/db/client';
import { abuseReports, users } from '@/db/schema';
import { getPublicPod } from '@/lib/pods/queries';
import { banUser, dismissReport, listReports, takedown, unbanUser } from '@/lib/admin/moderation';
import { ADMIN, auditActions, auditOf, failOnUpdate, makeDeps, mkLivePod, mkPod, mkReport, mkUser, podByName } from './helpers';

let db: Db;
let deps: ReturnType<typeof makeDeps>;
beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(() => {
  deps = makeDeps(db);
});

describe('takedown from a report', () => {
  it('suspends the pod, removes its DNS, actions every open report for it, audits and mails the owner', async () => {
    const u = await mkUser(db);
    const p = await mkLivePod(deps, u.id);
    const r1 = await mkReport(db, p.name);
    const r2 = await mkReport(db, p.name);
    const r = await takedown(deps, ADMIN, { reportId: r1.id, note: 'Phishing page for a bank', ban: false });
    expect(r).toEqual({ ok: true });

    expect((await podByName(db, p.name)).status).toBe('suspended');
    expect(deps.dns.sets.filter((s) => s.podId === p.id)).toEqual([]);
    expect(deps.dns.calls).toContain(`deletePod:${p.id}`);
    const reports = await db.select().from(abuseReports).where(eq(abuseReports.podName, p.name));
    for (const rep of reports) {
      expect(rep).toMatchObject({ status: 'actioned', decidedBy: '@boss', decisionNote: 'Phishing page for a bank' });
      expect(rep.resolvedAt).toEqual(new Date('2027-03-01T12:00:00Z'));
    }
    expect(reports.map((x) => x.id).sort()).toEqual([r1.id, r2.id].sort());

    const [row] = (await auditOf(db, p.name)).filter((a) => a.action === 'takedown');
    expect(row).toMatchObject({ userId: ADMIN.id, actor: '@boss', podName: p.name });
    expect(row.after).toEqual({ reason: 'report', note: 'Phishing page for a bank', report: r1.id });
    expect(row.before).toEqual({ host: 'vercel', records: p.records });

    expect(deps.mailer.sent).toHaveLength(1);
    expect(deps.mailer.sent[0]).toMatchObject({ to: u.email, replyTo: 'abuse@podu.dev' });
    expect(deps.mailer.sent[0].text).toContain('Phishing page for a bank');
  });

  it('the public lookup then shows taken-down, a takedown history row by Podu and no records', async () => {
    const u = await mkUser(db);
    const p = await mkLivePod(deps, u.id);
    const rep = await mkReport(db, p.name);
    await takedown(deps, ADMIN, { reportId: rep.id, note: 'Malware download', ban: false });
    const pub = await getPublicPod(deps, p.name);
    expect(pub?.status).toBe('taken-down');
    expect(pub?.records).toEqual({});
    expect(pub?.history).toContainEqual({ action: 'taken-down', at: '2027-03-01T12:00:00.000Z', by: 'Podu' });
  });

  it('dates the audit row no earlier than the pod (a clock behind the pod still shows in the history)', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { createdAt: new Date('2027-03-02T00:00:00Z') });
    await takedown(deps, ADMIN, { podName: p.name, note: 'Spam pages', ban: false });
    const [row] = (await auditOf(db, p.name)).filter((a) => a.action === 'takedown');
    expect(row.createdAt.getTime()).toBeGreaterThanOrEqual(p.createdAt.getTime());
    expect((await getPublicPod(deps, p.name))?.history.map((h) => h.action)).toContain('taken-down');
  });

  it('by pod name without a report: reason code "admin", no report id', async () => {
    const u = await mkUser(db);
    const p = await mkLivePod(deps, u.id);
    expect(await takedown(deps, ADMIN, { podName: p.name.toUpperCase(), note: 'Impersonation', ban: false })).toEqual({ ok: true });
    const [row] = (await auditOf(db, p.name)).filter((a) => a.action === 'takedown');
    expect(row.after).toEqual({ reason: 'admin', note: 'Impersonation' });
  });

  it('a DNS failure keeps the pod suspended and stores dns_error; the action still succeeds', async () => {
    const u = await mkUser(db);
    const p = await mkLivePod(deps, u.id);
    deps.dns.failNext(1);
    expect(await takedown(deps, ADMIN, { podName: p.name, note: 'Phishing', ban: false })).toEqual({ ok: true });
    const row = await podByName(db, p.name);
    expect(row.status).toBe('suspended');
    expect(row.dnsError).toBe('Simulated DNS failure');
  });

  it('refuses: 400 short note, 404 unknown report or pod, 409 already suspended, 409 decided report', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id);
    expect(await takedown(deps, ADMIN, { podName: p.name, note: 'x', ban: false })).toMatchObject({ ok: false, status: 400 });
    expect(await takedown(deps, ADMIN, { reportId: 99_999_999, note: 'Phishing', ban: false })).toMatchObject({ status: 404 });
    expect(await takedown(deps, ADMIN, { podName: 'no-such-pod-zz', note: 'Phishing', ban: false })).toEqual({ ok: false, status: 404, error: 'Pod not found.' });
    const gone = await mkReport(db, 'no-such-pod-yy');
    expect(await takedown(deps, ADMIN, { reportId: gone.id, note: 'Phishing', ban: false })).toEqual({ ok: false, status: 404, error: 'Pod not found.' });
    await takedown(deps, ADMIN, { podName: p.name, note: 'Phishing', ban: false });
    expect(await takedown(deps, ADMIN, { podName: p.name, note: 'Phishing', ban: false })).toEqual({ ok: false, status: 409, error: 'This pod is already taken down.' });
    const done = await mkReport(db, p.name, { status: 'dismissed' });
    expect(await takedown(deps, ADMIN, { reportId: done.id, note: 'Phishing', ban: false })).toEqual({ ok: false, status: 409, error: 'This report has already been decided.' });
  });

  it('rolls back the status change and the audit row when a later write in the transaction fails', async () => {
    const u = await mkUser(db);
    const p = await mkLivePod(deps, u.id);
    const rep = await mkReport(db, p.name);
    const undo = await failOnUpdate(db, 'abuse_reports', "new.decision_note = 'boom note'");
    try {
      await expect(takedown(deps, ADMIN, { reportId: rep.id, note: 'boom note', ban: false })).rejects.toThrow();
    } finally {
      await undo();
    }
    expect((await podByName(db, p.name)).status).toBe('active');
    expect((await auditOf(db, p.name)).filter((a) => a.action === 'takedown')).toEqual([]);
    expect(deps.dns.sets.some((s) => s.podId === p.id)).toBe(true);
    expect(deps.mailer.sent).toEqual([]);
  });
});

describe('take down and ban', () => {
  it('bans the owner, suspends every pod and removes all their DNS, audits ban + takedowns, one mail', async () => {
    const u = await mkUser(db);
    const p1 = await mkLivePod(deps, u.id);
    const p2 = await mkLivePod(deps, u.id);
    const p3 = await mkPod(db, u.id, { status: 'suspended' });
    const other = await mkLivePod(deps, (await mkUser(db)).id);
    const rep = await mkReport(db, p1.name);
    expect(await takedown(deps, ADMIN, { reportId: rep.id, note: 'Phishing across pods', ban: true })).toEqual({ ok: true });

    const [user] = await db.select().from(users).where(eq(users.id, u.id));
    expect(user.bannedAt).toEqual(new Date('2027-03-01T12:00:00Z'));
    expect(user.banReason).toBe('Phishing across pods');
    for (const p of [p1, p2, p3]) expect((await podByName(db, p.name)).status).toBe('suspended');
    expect((await podByName(db, other.name)).status).toBe('active');
    expect(deps.dns.sets.map((s) => s.podId)).toEqual([other.id]);

    const t1 = (await auditOf(db, p1.name)).find((a) => a.action === 'takedown');
    const t2 = (await auditOf(db, p2.name)).find((a) => a.action === 'takedown');
    expect(t1?.after).toMatchObject({ reason: 'report', report: rep.id });
    expect(t2?.after).toMatchObject({ reason: 'ban' });
    expect((await auditOf(db, p3.name)).filter((a) => a.action === 'takedown')).toEqual([]);
    const ban = (await auditActions(db, 'ban')).at(-1);
    expect(ban).toMatchObject({ userId: ADMIN.id, actor: '@boss', podName: null });
    expect(ban?.after).toEqual({ reason: 'ban', note: 'Phishing across pods', user: u.id, pods: [p1.name, p2.name].sort() });

    expect(deps.mailer.sent).toHaveLength(1);
    expect(deps.mailer.sent[0]).toMatchObject({ to: u.email, replyTo: 'abuse@podu.dev' });
    expect(deps.mailer.sent[0].subject).toMatch(/banned/i);
    expect(deps.mailer.sent[0].text).toContain('Phishing across pods');
    expect(deps.mailer.sent[0].text).toContain(`${p2.name}.podu.dev`);
  });

  it('409 when the owner is already banned (nothing changes)', async () => {
    const u = await mkUser(db, { bannedAt: new Date(), banReason: 'old' });
    const p = await mkPod(db, u.id);
    expect(await takedown(deps, ADMIN, { podName: p.name, note: 'Phishing', ban: true })).toEqual({ ok: false, status: 409, error: 'This user is already banned.' });
    expect((await podByName(db, p.name)).status).toBe('active');
  });
});

describe('ban and unban from Users', () => {
  it('ban suspends all pods; unban clears the ban but leaves pods suspended; both audited', async () => {
    const u = await mkUser(db);
    const p = await mkLivePod(deps, u.id);
    expect(await banUser(deps, ADMIN, u.id, 'Spam everywhere')).toEqual({ ok: true });
    expect((await podByName(db, p.name)).status).toBe('suspended');
    expect(deps.dns.sets.some((s) => s.podId === p.id)).toBe(false);
    expect(await banUser(deps, ADMIN, u.id, 'Spam everywhere')).toMatchObject({ status: 409 });

    expect(await unbanUser(deps, ADMIN, u.id, 'Appeal accepted')).toEqual({ ok: true });
    const [user] = await db.select().from(users).where(eq(users.id, u.id));
    expect(user.bannedAt).toBeNull();
    expect(user.banReason).toBeNull();
    expect((await podByName(db, p.name)).status).toBe('suspended');
    const unban = (await auditActions(db, 'unban')).at(-1);
    expect(unban).toMatchObject({ actor: '@boss', userId: ADMIN.id });
    expect(unban?.after).toEqual({ user: u.id, note: 'Appeal accepted' });
    expect(await unbanUser(deps, ADMIN, u.id, 'Appeal accepted')).toEqual({ ok: false, status: 409, error: 'This user is not banned.' });
    expect(await banUser(deps, ADMIN, 424242, 'Spam everywhere')).toEqual({ ok: false, status: 404, error: 'User not found.' });
    expect(await unbanUser(deps, ADMIN, u.id, '')).toMatchObject({ status: 400 });
  });
});

describe('dismiss', () => {
  it('marks the report dismissed with the note; the pod is untouched; 409 the second time', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id);
    const rep = await mkReport(db, p.name);
    expect(await dismissReport(deps, ADMIN, rep.id, 'Not abuse, a demo')).toEqual({ ok: true });
    const [row] = await db.select().from(abuseReports).where(eq(abuseReports.id, rep.id));
    expect(row).toMatchObject({ status: 'dismissed', decidedBy: '@boss', decisionNote: 'Not abuse, a demo' });
    expect(row.resolvedAt).not.toBeNull();
    expect((await podByName(db, p.name)).status).toBe('active');
    expect((await auditActions(db, 'report_dismiss')).at(-1)?.after).toEqual({ report: rep.id, note: 'Not abuse, a demo' });
    expect(await dismissReport(deps, ADMIN, rep.id, 'again')).toMatchObject({ status: 409 });
    expect(await dismissReport(deps, ADMIN, 99_999_999, 'Not abuse')).toMatchObject({ status: 404 });
    expect(await dismissReport(deps, ADMIN, rep.id, '')).toMatchObject({ status: 400 });
  });
});

describe('listReports', () => {
  it('open first, then newest; with the pod status and owner when the pod exists', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id);
    const closed = await mkReport(db, p.name, { status: 'dismissed', createdAt: new Date('2027-02-28T00:00:00Z') });
    const open = await mkReport(db, p.name, { createdAt: new Date('2027-01-01T00:00:00Z') });
    const orphan = await mkReport(db, 'nopod-zz', { createdAt: new Date('2027-01-02T00:00:00Z') });
    const list = await listReports(deps);
    const ids = list.map((r) => r.id);
    expect(ids.indexOf(open.id)).toBeLessThan(ids.indexOf(closed.id));
    expect(ids.indexOf(orphan.id)).toBeLessThan(ids.indexOf(open.id));
    expect(list.find((r) => r.id === open.id)).toMatchObject({ podName: p.name, podStatus: 'active', owner: u.login, reason: 'phishing', status: 'open' });
    expect(list.find((r) => r.id === orphan.id)).toMatchObject({ podStatus: null, owner: null });
    const firstClosed = list.findIndex((r) => r.status !== 'open');
    expect(list.slice(firstClosed).every((r) => r.status !== 'open')).toBe(true);
  });
});
