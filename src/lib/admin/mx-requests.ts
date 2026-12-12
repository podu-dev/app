import { and, desc, eq, notInArray, sql } from 'drizzle-orm';
import { mxRequests, pods, users } from '@/db/schema';
import { ownerEmail } from '@/lib/cron/common';
import type { DnsError } from '@/lib/dns/types';
import { notifyUser } from '@/lib/mail/notify';
import { mxDecision } from '@/lib/mail/templates';
import type { MxEntry, PodRecords } from '@/lib/pods/records';
import { nextSeq, type Deps, type SessionUser } from '@/lib/pods/service';
import { canonicalHost } from '@/lib/pods/validate';
import { withMx } from '@/lib/requests/mx';
import { onARecords } from '@/lib/requests/mx-rules';
import type { RequestStatus } from '@/lib/requests/shared';
import { actorOf, adminAudit, applyAndSettle, clockOf, deleteDns, err, optionalNote, requiredNote, type AdminResult } from './common';

const DAY_MS = 86_400_000;
const LIST_LIMIT = 100;
const LOCKED = ['suspended', 'deleting'];
const DECIDED = err(409, 'This request has already been decided.');
const NOT_FOUND = err(404, 'Request not found.');
const MX_REFUSED = err(409, 'The DNS provider refused these MX records: they could not be written. The pod keeps its old records and the request is open again.');
const UNDECIDED = { status: 'open' as const, decidedBy: null, decidedAt: null, decisionNote: null };
const iso = (d: Date | null) => (d ? d.toISOString() : null);
const recordsAre = (r: PodRecords) => sql`${pods.records} = ${JSON.stringify(r)}::jsonb`;

export type AdminMxRequest = {
  id: number;
  podName: string;
  podStatus: string;
  podTarget: string[];
  podOnA: boolean;
  owner: string;
  ownerId: number;
  accountAgeDays: number;
  mailServers: MxEntry[];
  provider: string;
  reason: string;
  status: RequestStatus;
  decidedBy: string | null;
  decisionNote: string | null;
  createdAt: string;
  decidedAt: string | null;
};

export async function listMxRequests(deps: Deps): Promise<AdminMxRequest[]> {
  const now = clockOf(deps);
  const rows = await deps.db
    .select({ r: mxRequests, podName: pods.name, podStatus: pods.status, host: pods.host, records: pods.records, owner: users.login, ownerId: users.id, ghCreatedAt: users.ghCreatedAt })
    .from(mxRequests)
    .innerJoin(pods, eq(pods.id, mxRequests.podId))
    .innerJoin(users, eq(users.id, pods.userId))
    .orderBy(sql`case when ${mxRequests.status} = 'open' then 0 else 1 end`, desc(mxRequests.createdAt), desc(mxRequests.id))
    .limit(LIST_LIMIT);
  return rows.map(({ r, ...x }) => ({
    id: r.id,
    podName: x.podName,
    podStatus: x.podStatus,
    podTarget: x.records['@']?.A ?? [],
    podOnA: onARecords(x),
    owner: x.owner,
    ownerId: x.ownerId,
    accountAgeDays: Math.floor((now.getTime() - x.ghCreatedAt.getTime()) / DAY_MS),
    mailServers: r.mailServers,
    provider: r.provider,
    reason: r.reason,
    status: r.status,
    decidedBy: r.decidedBy,
    decisionNote: r.decisionNote,
    createdAt: r.createdAt.toISOString(),
    decidedAt: iso(r.decidedAt),
  }));
}

export async function approveMxRequest(deps: Deps, admin: SessionUser, id: number, rawNote: string): Promise<AdminResult<{ status: 'active' | 'pending' }>> {
  const n = optionalNote(rawNote);
  if ('ok' in n) return n;
  const now = clockOf(deps);
  const out = await deps.db.transaction(async (tx) => {
    const [req] = await tx.select().from(mxRequests).where(eq(mxRequests.id, id)).for('update');
    if (!req) return NOT_FOUND;
    if (req.status !== 'open') return DECIDED;
    const [pod] = await tx.select().from(pods).where(eq(pods.id, req.podId)).for('update');
    if (!pod || LOCKED.includes(pod.status)) return err(409, 'This pod is taken down or being deleted.');
    const [owner] = await tx.select({ bannedAt: users.bannedAt }).from(users).where(eq(users.id, pod.userId));
    if (!owner || owner.bannedAt) return err(409, 'The owner is banned.');
    if (!onARecords(pod)) return err(409, 'This pod no longer points at A records, so MX records cannot sit next to it.');
    const built = withMx(pod.records, req.mailServers.map((m) => ({ priority: m.priority, host: canonicalHost(m.host) })));
    if (!built.ok) return err(400, built.error);
    await tx.update(pods).set({ records: built.records, status: 'pending', dnsError: null, pointSeq: nextSeq, updatedAt: now }).where(eq(pods.id, pod.id));
    await tx.update(mxRequests).set({ status: 'approved', decidedBy: actorOf(admin), decidedAt: now, decisionNote: n.note }).where(eq(mxRequests.id, id));
    await adminAudit(tx, now, admin, 'mx_approve', pod.name, { host: pod.host, records: pod.records }, { host: pod.host, records: built.records, request: id });
    return { ok: true as const, pod, records: built.records };
  });
  if (!out.ok) return out;
  const status = await applyAndSettle(deps, out.pod.id, out.pod.name, out.records);
  if (typeof status === 'object') return undoMxApproval(deps, admin, id, out.pod, out.records, status.refused);
  await notifyUser(deps, await ownerEmail(deps, out.pod.userId), mxDecision(out.pod.name, true, n.note ?? undefined));
  return { ok: true, status };
}

async function undoMxApproval(
  deps: Deps, admin: SessionUser, id: number, pod: typeof pods.$inferSelect, records: PodRecords, refused: DnsError,
): Promise<AdminResult<{ status: 'active' | 'pending' }>> {
  const now = clockOf(deps);
  const restored = await deps.db.transaction(async (tx) => {
    const rows = await tx
      .update(pods)
      .set({ records: pod.records, status: 'pending', dnsError: refused.message, updatedAt: now })
      .where(and(eq(pods.id, pod.id), recordsAre(records), notInArray(pods.status, LOCKED)))
      .returning({ id: pods.id });
    const [other] = await tx.select({ id: mxRequests.id }).from(mxRequests).where(and(eq(mxRequests.podId, pod.id), eq(mxRequests.status, 'open')));
    const decision = other ? { status: 'rejected' as const, decisionNote: 'The DNS provider refused these MX records.' } : UNDECIDED;
    await tx.update(mxRequests).set(decision).where(and(eq(mxRequests.id, id), eq(mxRequests.status, 'approved')));
    await adminAudit(tx, now, admin, 'mx_approve_failed', pod.name, { records }, { request: id, error: refused.message, records: pod.records, reopened: !other });
    if (rows.length) return true;
    const [cur] = await tx.select({ status: pods.status }).from(pods).where(eq(pods.id, pod.id));
    return !!cur && !LOCKED.includes(cur.status);
  });
  if (!restored) await deleteDns(deps, pod.id);
  return MX_REFUSED;
}

export async function rejectMxRequest(deps: Deps, admin: SessionUser, id: number, rawNote: string): Promise<AdminResult> {
  const n = requiredNote(rawNote);
  if ('ok' in n) return n;
  const now = clockOf(deps);
  const out = await deps.db.transaction(async (tx) => {
    const [row] = await tx
      .select({ r: mxRequests, name: pods.name, userId: pods.userId })
      .from(mxRequests)
      .innerJoin(pods, eq(pods.id, mxRequests.podId))
      .where(eq(mxRequests.id, id))
      .for('update', { of: mxRequests });
    if (!row) return NOT_FOUND;
    if (row.r.status !== 'open') return DECIDED;
    await tx.update(mxRequests).set({ status: 'rejected', decidedBy: actorOf(admin), decidedAt: now, decisionNote: n.note }).where(eq(mxRequests.id, id));
    await adminAudit(tx, now, admin, 'mx_reject', row.name, null, { request: id, note: n.note });
    return { ok: true as const, name: row.name, userId: row.userId };
  });
  if (!out.ok) return out;
  await notifyUser(deps, await ownerEmail(deps, out.userId), mxDecision(out.name, false, n.note));
  return { ok: true };
}
