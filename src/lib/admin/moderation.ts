import { and, asc, desc, eq, ne, sql } from 'drizzle-orm';
import { abuseReports, pods, users } from '@/db/schema';
import { ownerEmail } from '@/lib/cron/common';
import { deliverNow, queueStatus, type OutboxRow } from '@/lib/desk/outbox';
import { notifyUser } from '@/lib/mail/notify';
import { accountBanned, podTakenDown } from '@/lib/mail/templates';
import { normName, type Deps, type SessionUser } from '@/lib/pods/service';
import { removePodSharedTxt } from '@/lib/pods/shared-sync';
import { dropDdnsToken } from '@/lib/pods/ddns-token';
import { actorOf, adminAudit, clockOf, deleteDns, err, requiredNote, type AdminResult, type Tx } from './common';
import { accountLogin } from '@/lib/account/sign-ins';

const ABUSE = 'abuse@podu.dev';
/**
 * Transparency codes (the monthly transparency counts group takedowns by after.reason): 'report' for a takedown from an abuse
 * report, 'admin' for one by pod name without a report, 'ban' for the other pods of a banned owner. Free text goes in
 * after.note.
 */
type TakedownCode = 'report' | 'admin' | 'ban';
type PodRow = typeof pods.$inferSelect;
type Done = { suspended: { id: number; name: string }[]; owner: { id: number; login: string }; banned: boolean; name: string };
type Queued = (OutboxRow | undefined)[];

/**
 * Suspends one pod with its `takedown` audit row, inside the caller's transaction. Conditional on the pod not being
 * suspended already. The row is dated no earlier than the pod, so the public history (bounded by created_at) shows it.
 */
async function suspendInTx(tx: Tx, now: Date, admin: SessionUser, pod: PodRow, code: TakedownCode, note: string, report: number | null): Promise<boolean> {
  const [row] = await tx
    .update(pods)
    .set({ status: 'suspended', updatedAt: now })
    .where(and(eq(pods.id, pod.id), ne(pods.status, 'suspended')))
    .returning({ host: pods.host, records: pods.records });
  if (!row) return false;
  await dropDdnsToken(tx, pod.id);
  const at = now.getTime() < pod.createdAt.getTime() ? pod.createdAt : now;
  const after = code === 'report' ? { reason: code, note, report } : { reason: code, note };
  await adminAudit(tx, at, admin, 'takedown', pod.name, { host: row.host, records: row.records }, after);
  return true;
}

/** Bans a locked user row and suspends every pod of theirs that isn't suspended yet. `already` = pods this action took down first. */
async function banInTx(tx: Tx, now: Date, admin: SessionUser, userId: number, note: string, already: PodRow[]): Promise<PodRow[]> {
  await tx.update(users).set({ bannedAt: now, banReason: note }).where(eq(users.id, userId));
  const rest = await tx.select().from(pods).where(and(eq(pods.userId, userId), ne(pods.status, 'suspended'))).orderBy(asc(pods.id)).for('update');
  const done: PodRow[] = [];
  for (const p of rest) if (await suspendInTx(tx, now, admin, p, 'ban', note, null)) done.push(p);
  const names = [...already, ...done].map((p) => p.name).sort();
  await adminAudit(tx, now, admin, 'ban', null, null, { reason: 'ban', note, user: userId, pods: names });
  return done;
}

/** After the commit: DNS removal for each suspended pod (a failure is stored as dns_error; the sync removes leftovers), then the owner's mail. */
async function finish(deps: Deps, done: Done, note: string): Promise<void> {
  const now = clockOf(deps);
  for (const p of done.suspended) {
    await removePodSharedTxt(deps, p.id);
    const failed = await deleteDns(deps, p.id);
    if (failed) await deps.db.update(pods).set({ dnsError: failed.message, updatedAt: now }).where(and(eq(pods.id, p.id), eq(pods.status, 'suspended')));
  }
  const to = await ownerEmail(deps, done.owner.id);
  const mail = done.banned ? accountBanned(await accountLogin(deps.db, done.owner.id, done.owner.login), note, done.suspended.map((p) => p.name)) : podTakenDown(done.name, note, ABUSE);
  await notifyUser(deps, to, mail, ABUSE);
}

export type TakedownInput = { reportId?: number; podName?: string; note: string; ban: boolean };

/**
 * Take down a pod (from a report, or by name). The pod is suspended, every open report for its
 * name is actioned, and with `ban` the owner is banned and all their pods suspended: all in one transaction with the
 * audit rows. DNS removal and the owner's mail follow the commit and never fail the action.
 */
export async function takedown(deps: Deps, admin: SessionUser, input: TakedownInput): Promise<AdminResult> {
  const n = requiredNote(input.note);
  if ('ok' in n) return n;
  const now = clockOf(deps);
  const out = await deps.db.transaction(async (tx): Promise<AdminResult<{ done: Done; desk: Queued }>> => {
    let podName = normName(input.podName ?? '');
    let report: number | null = null;
    if (input.reportId !== undefined) {
      const [rep] = await tx.select().from(abuseReports).where(eq(abuseReports.id, input.reportId)).for('update');
      if (!rep) return err(404, 'Report not found.');
      if (rep.status !== 'open') return err(409, 'This report has already been decided.');
      podName = rep.podName;
      report = rep.id;
    }
    const [pod] = await tx.select().from(pods).where(eq(pods.name, podName)).for('update');
    if (!pod) return err(404, 'Pod not found.');
    if (pod.status === 'suspended') return err(409, 'This pod is already taken down.');
    const [owner] = await tx.select({ id: users.id, login: users.login, bannedAt: users.bannedAt }).from(users).where(eq(users.id, pod.userId)).for('update');
    if (input.ban && owner.bannedAt) return err(409, 'This user is already banned.');

    await suspendInTx(tx, now, admin, pod, report === null ? 'admin' : 'report', n.note, report);
    const others = input.ban ? await banInTx(tx, now, admin, owner.id, n.note, [pod]) : [];
    const actioned = await tx
      .update(abuseReports)
      .set({ status: 'actioned', decidedBy: actorOf(admin), decisionNote: n.note, resolvedAt: now })
      .where(and(eq(abuseReports.podName, pod.name), eq(abuseReports.status, 'open')))
      .returning({ id: abuseReports.id });
    // Podu Desk learns the decision on every report this closed (same transaction; delivered after the commit).
    const desk: Queued = [];
    for (const r of actioned.sort((a, b) => a.id - b.id)) desk.push(...(await queueStatus(tx, r.id, 'taken_down', n.note, now)));
    const suspended = [pod, ...others].map((p) => ({ id: p.id, name: p.name }));
    return { ok: true, done: { suspended, owner: { id: owner.id, login: owner.login }, banned: input.ban, name: pod.name }, desk };
  });
  if (!out.ok) return out;
  await finish(deps, out.done, n.note);
  await deliverNow(deps, out.desk);
  return { ok: true };
}

/** Admin › Users: ban a user (reason required) and suspend all their pods; one mail with the reason and the appeal route. */
export async function banUser(deps: Deps, admin: SessionUser, userId: number, reason: string): Promise<AdminResult> {
  const n = requiredNote(reason);
  if ('ok' in n) return n;
  const now = clockOf(deps);
  const out = await deps.db.transaction(async (tx): Promise<AdminResult<{ done: Done }>> => {
    const [u] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
    if (!u) return err(404, 'User not found.');
    if (u.bannedAt) return err(409, 'This user is already banned.');
    const done = await banInTx(tx, now, admin, u.id, n.note, []);
    return { ok: true, done: { suspended: done.map((p) => ({ id: p.id, name: p.name })), owner: { id: u.id, login: u.login }, banned: true, name: '' } };
  });
  if (!out.ok) return out;
  await finish(deps, out.done, n.note);
  return { ok: true };
}

/** Clears the ban. Pods stay suspended until each is restored or released. */
export async function unbanUser(deps: Deps, admin: SessionUser, userId: number, reason: string): Promise<AdminResult> {
  const n = requiredNote(reason);
  if ('ok' in n) return n;
  const now = clockOf(deps);
  return deps.db.transaction(async (tx): Promise<AdminResult> => {
    const [u] = await tx.select().from(users).where(eq(users.id, userId)).for('update');
    if (!u) return err(404, 'User not found.');
    if (!u.bannedAt) return err(409, 'This user is not banned.');
    await tx.update(users).set({ bannedAt: null, banReason: null }).where(eq(users.id, userId));
    await adminAudit(tx, now, admin, 'unban', null, { bannedAt: u.bannedAt.toISOString(), banReason: u.banReason }, { user: userId, note: n.note });
    return { ok: true };
  });
}

/** Closes a report without action; Podu Desk gets a `dismissed` status (queued in the same transaction). */
export async function dismissReport(deps: Deps, admin: SessionUser, reportId: number, note: string): Promise<AdminResult> {
  const n = requiredNote(note);
  if ('ok' in n) return n;
  const now = clockOf(deps);
  const out = await deps.db.transaction(async (tx): Promise<AdminResult<{ desk: Queued }>> => {
    const [rep] = await tx.select().from(abuseReports).where(eq(abuseReports.id, reportId)).for('update');
    if (!rep) return err(404, 'Report not found.');
    if (rep.status !== 'open') return err(409, 'This report has already been decided.');
    await tx.update(abuseReports).set({ status: 'dismissed', decidedBy: actorOf(admin), decisionNote: n.note, resolvedAt: now }).where(eq(abuseReports.id, reportId));
    await adminAudit(tx, now, admin, 'report_dismiss', rep.podName, null, { report: reportId, note: n.note });
    return { ok: true, desk: await queueStatus(tx, reportId, 'dismissed', n.note, now) };
  });
  if (!out.ok) return out;
  await deliverNow(deps, out.desk);
  return { ok: true };
}

export type AdminReport = {
  id: number;
  podName: string;
  /** Null when no pod has that name (any more). */
  podStatus: string | null;
  owner: string | null;
  reason: string;
  details: string;
  reporterEmail: string | null;
  status: 'open' | 'actioned' | 'dismissed';
  decidedBy: string | null;
  decisionNote: string | null;
  createdAt: string;
  resolvedAt: string | null;
};

/** Admin › Reports: open first, then newest (100). */
export async function listReports(deps: Pick<Deps, 'db'>): Promise<AdminReport[]> {
  const rows = await deps.db
    .select({ r: abuseReports, podStatus: pods.status, owner: users.login })
    .from(abuseReports)
    .leftJoin(pods, eq(pods.name, abuseReports.podName))
    .leftJoin(users, eq(users.id, pods.userId))
    .orderBy(sql`case when ${abuseReports.status} = 'open' then 0 else 1 end`, desc(abuseReports.createdAt), desc(abuseReports.id))
    .limit(100);
  return rows.map(({ r, podStatus, owner }) => ({
    id: r.id,
    podName: r.podName,
    podStatus,
    owner,
    reason: r.reason,
    details: r.details,
    reporterEmail: r.reporterEmail,
    status: r.status,
    decidedBy: r.decidedBy,
    decisionNote: r.decisionNote,
    createdAt: r.createdAt.toISOString(),
    resolvedAt: r.resolvedAt ? r.resolvedAt.toISOString() : null,
  }));
}
