import { and, count, desc, eq, notInArray, sql } from 'drizzle-orm';
import { isUniqueViolation } from '@/db/errors';
import { auditLog, nameRequests, nsRequests, pods, reservedNames, users } from '@/db/schema';
import { ownerEmail } from '@/lib/cron/common';
import { notifyUser } from '@/lib/mail/notify';
import { nameDecision, nsDecision, podReserved } from '@/lib/mail/templates';
import { resolves } from '@/lib/net/doh';
import { LIMITS } from '@/lib/pods/constants';
import { buildOverrides, classifyName } from '@/lib/pods/policy';
import { validateRecords, type PodRecords } from '@/lib/pods/records';
import { effectivePodLimit, nextSeq, pointedNow, reservedAudit, reserveUntil, type Deps, type SessionUser } from '@/lib/pods/service';
import { removePodSharedTxt } from '@/lib/pods/shared-sync';
import { dropDdnsToken } from '@/lib/pods/ddns-token';
import { canonicalHost, validateNameservers } from '@/lib/pods/validate';
import type { RequestStatus } from '@/lib/requests/shared';
import type { DnsError } from '@/lib/dns/types';
import { actorOf, adminAudit, applyAndSettle, clockOf, deleteDns, err, optionalNote, podCountOfUser, requiredNote, type AdminResult } from './common';

const DAY_MS = 86_400_000;
const LIST_LIMIT = 100;
/** At most this many distinct nameservers are looked up per NS page render (each is 1–2 DoH queries); the rest read as not checked. */
export const NS_LOOKUP_CAP = 40;
const LOCKED = ['suspended', 'deleting'];
const DECIDED = err(409, 'This request has already been decided.');
const NOT_FOUND = err(404, 'Request not found.');
const openFirst = (status: typeof nsRequests.status | typeof nameRequests.status) => sql`case when ${status} = 'open' then 0 else 1 end`;
const ageDays = (now: Date, since: Date) => Math.floor((now.getTime() - since.getTime()) / DAY_MS);
const iso = (d: Date | null) => (d ? d.toISOString() : null);
/** Shown to the admin when the provider refuses for good. The provider's own message goes only to the audit row. */
const NS_REFUSED = err(409, 'The DNS provider refused these nameservers: they could not be written. The pod keeps its old records and the request is open again.');
const UNDECIDED = { status: 'open' as const, decidedBy: null, decidedAt: null, decisionNote: null };

// ---------- NS requests ----------

export type AdminNsRequest = {
  id: number;
  podName: string;
  podStatus: string;
  owner: string;
  ownerId: number;
  accountAgeDays: number;
  /** resolves: null for decided requests (only open ones are looked up). */
  nameservers: { host: string; resolves: boolean | null }[];
  reason: string;
  status: RequestStatus;
  decidedBy: string | null;
  decisionNote: string | null;
  createdAt: string;
  decidedAt: string | null;
};

/** Admin › NS requests: open first, then newest. Each open request's nameservers are looked up (DoH, injectable). */
export async function listNsRequests(deps: Deps, resolveImpl: (host: string) => Promise<boolean> = (h) => resolves(h)): Promise<AdminNsRequest[]> {
  const now = clockOf(deps);
  const rows = await deps.db
    .select({ r: nsRequests, podName: pods.name, podStatus: pods.status, owner: users.login, ownerId: users.id, ghCreatedAt: users.ghCreatedAt })
    .from(nsRequests)
    .innerJoin(pods, eq(pods.id, nsRequests.podId))
    .innerJoin(users, eq(users.id, pods.userId))
    .orderBy(openFirst(nsRequests.status), desc(nsRequests.createdAt), desc(nsRequests.id))
    .limit(LIST_LIMIT);
  // Distinct hosts of open requests, newest first, looked up once each and capped (no 600-query fan-out).
  const hosts = [...new Set(rows.filter(({ r }) => r.status === 'open').flatMap(({ r }) => r.nameservers.map(canonicalHost)))].slice(0, NS_LOOKUP_CAP);
  const looked = new Map(await Promise.all(hosts.map(async (h) => [h, await resolveImpl(h)] as const)));
  return Promise.all(
    rows.map(async ({ r, ...x }) => ({
      id: r.id,
      podName: x.podName,
      podStatus: x.podStatus,
      owner: x.owner,
      ownerId: x.ownerId,
      accountAgeDays: ageDays(now, x.ghCreatedAt),
      nameservers: r.nameservers.map((host) => ({ host, resolves: r.status === 'open' ? (looked.get(canonicalHost(host)) ?? null) : null })),
      reason: r.reason,
      status: r.status,
      decidedBy: r.decidedBy,
      decisionNote: r.decisionNote,
      createdAt: r.createdAt.toISOString(),
      decidedAt: iso(r.decidedAt),
    })),
  );
}

/**
 * Approve. The stored nameservers are normalised and re-validated; the pod's records become
 * {"@": {"NS": [...]}} with host `ns` (status pending), the request is approved and audited, all in one transaction.
 * After the commit the records are applied through the provider (a retryable DnsError leaves the pod pending with
 * dns_error; the sync retries) and the owner is mailed: "pod live" first when this is the pod's first activation (a
 * reserved pod), then the decision. A permanent refusal undoes the approval (undoNsApproval): no mail.
 */
export async function approveNsRequest(deps: Deps, admin: SessionUser, id: number, rawNote: string): Promise<AdminResult<{ status: 'active' | 'pending' }>> {
  const n = optionalNote(rawNote);
  if ('ok' in n) return n;
  const now = clockOf(deps);
  const out = await deps.db.transaction(async (tx) => {
    const [req] = await tx.select().from(nsRequests).where(eq(nsRequests.id, id)).for('update');
    if (!req) return NOT_FOUND;
    if (req.status !== 'open') return DECIDED;
    const [pod] = await tx.select().from(pods).where(eq(pods.id, req.podId)).for('update');
    if (!pod || LOCKED.includes(pod.status)) return err(409, 'This pod is taken down or being deleted.');
    const ns = req.nameservers.map(canonicalHost);
    const valid = validateNameservers(ns);
    if (!valid.ok) return err(400, valid.error);
    const records: PodRecords = { '@': { NS: ns } };
    const checked = validateRecords(records, { allowNs: true });
    if (!checked.ok) return err(400, checked.error);
    // Delegating a reserved pod points it elsewhere: its pointing clock stops (restored if the provider refuses).
    await tx.update(pods).set({ host: 'ns', records, status: 'pending', dnsError: null, ...pointedNow(now), pointSeq: nextSeq, updatedAt: now }).where(eq(pods.id, pod.id));
    await dropDdnsToken(tx, pod.id);
    await tx.update(nsRequests).set({ status: 'approved', decidedBy: actorOf(admin), decidedAt: now, decisionNote: n.note }).where(eq(nsRequests.id, id));
    await adminAudit(tx, now, admin, 'ns_approve', pod.name, { host: pod.host, records: pod.records }, { host: 'ns', records, request: id });
    return { ok: true as const, pod, records };
  });
  if (!out.ok) return out;
  // A delegated pod publishes nothing at the parent: its shared verification values (`_vercel`) go.
  // They are not restored if the provider then refuses the NS records and the approval is undone: the owner adds them again.
  await removePodSharedTxt(deps, out.pod.id);
  const status = await applyAndSettle(deps, out.pod.id, out.pod.name, out.records, { announceFirst: true });
  if (typeof status === 'object') return undoNsApproval(deps, admin, id, out.pod, out.records, status.refused);
  await notifyUser(deps, await ownerEmail(deps, out.pod.userId), nsDecision(out.pod.name, true, n.note ?? undefined));
  return { ok: true, status };
}

/**
 * The provider refused the nameservers for good (DNS may be half-changed): the pod gets its previous host and records
 * back as pending, so the sync re-applies them (as a refused owner edit does), and the request is open again. If the
 * pod was taken down or deleted meanwhile, the NS records are removed instead; an owner edit that moved it off `ns`
 * meanwhile is left alone. Another open request for the pod (sent in the meantime) keeps its place: this one is then
 * closed as rejected.
 */
async function undoNsApproval(
  deps: Deps, admin: SessionUser, id: number, pod: typeof pods.$inferSelect, records: PodRecords, refused: DnsError,
): Promise<AdminResult<{ status: 'active' | 'pending' }>> {
  const now = clockOf(deps);
  // A reserved pod goes back to reserved with its clock; anything else to pending, so the sync re-applies its records.
  const back = pod.status === 'reserved'
    ? { status: 'reserved', pointedAt: pod.pointedAt, reservedUntil: pod.reservedUntil, reminder7At: pod.reminder7At, reminder1At: pod.reminder1At }
    : { status: 'pending' };
  const restored = await deps.db.transaction(async (tx) => {
    const rows = await tx
      .update(pods)
      .set({ host: pod.host, records: pod.records, ...back, dnsError: refused.message, updatedAt: now })
      .where(and(eq(pods.id, pod.id), eq(pods.host, 'ns'), notInArray(pods.status, LOCKED)))
      .returning({ id: pods.id });
    const [other] = await tx.select({ id: nsRequests.id }).from(nsRequests).where(and(eq(nsRequests.podId, pod.id), eq(nsRequests.status, 'open')));
    const decision = other ? { status: 'rejected' as const, decisionNote: 'The DNS provider refused these nameservers.' } : UNDECIDED;
    await tx.update(nsRequests).set(decision).where(and(eq(nsRequests.id, id), eq(nsRequests.status, 'approved')));
    await adminAudit(tx, now, admin, 'ns_approve_failed', pod.name, { host: 'ns', records }, { request: id, error: refused.message, host: pod.host, records: pod.records, reopened: !other });
    if (rows.length) return true;
    // Not restored: drop the NS records only if the pod is gone or locked. An owner edit that moved the pod off `ns`
    // meanwhile has already written its own records, which must stay.
    const [cur] = await tx.select({ status: pods.status }).from(pods).where(eq(pods.id, pod.id));
    return !!cur && !LOCKED.includes(cur.status);
  });
  if (!restored) await deleteDns(deps, pod.id);
  return NS_REFUSED;
}

/** Reject with a required note. The pod keeps its records. */
export async function rejectNsRequest(deps: Deps, admin: SessionUser, id: number, rawNote: string): Promise<AdminResult> {
  const n = requiredNote(rawNote);
  if ('ok' in n) return n;
  const now = clockOf(deps);
  const out = await deps.db.transaction(async (tx) => {
    const [row] = await tx.select({ r: nsRequests, name: pods.name, userId: pods.userId }).from(nsRequests).innerJoin(pods, eq(pods.id, nsRequests.podId)).where(eq(nsRequests.id, id)).for('update', { of: nsRequests });
    if (!row) return NOT_FOUND;
    if (row.r.status !== 'open') return DECIDED;
    await tx.update(nsRequests).set({ status: 'rejected', decidedBy: actorOf(admin), decidedAt: now, decisionNote: n.note }).where(eq(nsRequests.id, id));
    await adminAudit(tx, now, admin, 'ns_reject', row.name, null, { request: id, note: n.note });
    return { ok: true as const, name: row.name, userId: row.userId };
  });
  if (!out.ok) return out;
  await notifyUser(deps, await ownerEmail(deps, out.userId), nsDecision(out.name, false, n.note));
  return { ok: true };
}

// ---------- Name requests ----------

export type AdminNameRequest = {
  id: number;
  name: string;
  requester: string;
  requesterId: number;
  accountAgeDays: number;
  banned: boolean;
  podsUsed: number;
  podLimit: number;
  /** A target stored by a request from before the reserved lifecycle; null for every request since (name + reason only). */
  host: string | null;
  records: PodRecords | null;
  reason: string;
  status: RequestStatus;
  decidedBy: string | null;
  decisionNote: string | null;
  createdAt: string;
  decidedAt: string | null;
};

/** Admin › Name requests: open first, then newest, with the requester's account age and pod count. */
export async function listNameRequests(deps: Deps): Promise<AdminNameRequest[]> {
  const now = clockOf(deps);
  const rows = await deps.db
    .select({
      r: nameRequests,
      login: users.login,
      ghCreatedAt: users.ghCreatedAt,
      bannedAt: users.bannedAt,
      podLimit: users.podLimit,
      podsUsed: podCountOfUser,
    })
    .from(nameRequests)
    .innerJoin(users, eq(users.id, nameRequests.userId))
    .orderBy(openFirst(nameRequests.status), desc(nameRequests.createdAt), desc(nameRequests.id))
    .limit(LIST_LIMIT);
  return rows.map(({ r, ...u }) => ({
    id: r.id,
    name: r.name,
    requester: u.login,
    requesterId: r.userId,
    accountAgeDays: ageDays(now, u.ghCreatedAt),
    banned: u.bannedAt !== null,
    podsUsed: Number(u.podsUsed),
    podLimit: effectivePodLimit(u),
    host: r.host,
    records: r.records,
    reason: r.reason,
    status: r.status,
    decidedBy: r.decidedBy,
    decisionNote: r.decisionNote,
    createdAt: r.createdAt.toISOString(),
    decidedAt: iso(r.decidedAt),
  }));
}

/**
 * With the reserved lifecycle: approve creates a reserved pod for the requester with a fresh
 * RESERVE_DAYS clock, through the claim rules (no reCAPTCHA, no request-only refusal). No DNS: the requester points it
 * from the pod page like any claim. In one transaction: the request and the requester's user row are locked; ban,
 * account age, the effective limit and the name are re-checked; the pod is inserted (reserved) with a `claim` audit row
 * attributed to the requester (so the public history shows the claim) and a `name_approve` row for the admin; the
 * request is approved. After the commit the requester is mailed (podReserved: the approval, the note, the clock). A
 * target stored by an older request is not used.
 */
export async function approveNameRequest(deps: Deps, admin: SessionUser, id: number, rawNote: string): Promise<AdminResult<{ status: 'reserved'; reservedUntil: Date }>> {
  const n = optionalNote(rawNote);
  if ('ok' in n) return n;
  const now = clockOf(deps);
  let out;
  try {
    out = await deps.db.transaction(async (tx) => {
      const [req] = await tx.select().from(nameRequests).where(eq(nameRequests.id, id)).for('update');
      if (!req) return NOT_FOUND;
      if (req.status !== 'open') return DECIDED;
      // The name policy again, as a claim would run it (the owner's overrides may have changed since the request);
      // only the request-only verdict is waived, since approving it is the point.
      const verdict = classifyName(req.name, buildOverrides(await tx.select().from(reservedNames)));
      if (verdict.kind === 'blocked' || verdict.kind === 'invalid') return err(409, `This name can't be given out any more: ${verdict.message}`);
      const [u] = await tx.select().from(users).where(eq(users.id, req.userId)).for('update');
      if (!u) return err(404, 'User not found.');
      if (u.bannedAt) return err(409, 'The user is banned.');
      if (u.ghCreatedAt.getTime() + LIMITS.minAccountAgeDays * DAY_MS > now.getTime()) {
        return err(409, `The account is under ${LIMITS.minAccountAgeDays} days old.`);
      }
      const [{ used }] = await tx.select({ used: count() }).from(pods).where(eq(pods.userId, u.id));
      if (used >= effectivePodLimit(u)) return err(409, 'The user is at their pod limit.');
      const [taken] = await tx.select({ id: pods.id }).from(pods).where(eq(pods.name, req.name));
      if (taken) return err(409, 'Taken.');
      const reservedUntil = reserveUntil(now);
      await tx.insert(pods).values({ name: req.name, userId: u.id, host: null, records: {}, status: 'reserved', reservedUntil, createdAt: now, updatedAt: now });
      await tx.insert(auditLog).values({ userId: u.id, actor: '@' + u.login, action: 'claim', podName: req.name, before: null, after: reservedAudit(reservedUntil), createdAt: now });
      await adminAudit(tx, now, admin, 'name_approve', req.name, null, { request: id, user: u.id });
      await tx.update(nameRequests).set({ status: 'approved', decidedBy: actorOf(admin), decidedAt: now, decisionNote: n.note }).where(eq(nameRequests.id, id));
      return { ok: true as const, name: req.name, email: u.email, reservedUntil };
    });
  } catch (e) {
    if (isUniqueViolation(e, 'pods_name_unique')) return err(409, 'Taken.');
    throw e;
  }
  if (!out.ok) return out;
  // One mail: the decision and the pointing clock.
  await notifyUser(deps, out.email, podReserved(out.name, out.reservedUntil, { approved: true, note: n.note ?? undefined }));
  return { ok: true, status: 'reserved', reservedUntil: out.reservedUntil };
}

/** Reject with a required note; the requester is mailed. */
export async function rejectNameRequest(deps: Deps, admin: SessionUser, id: number, rawNote: string): Promise<AdminResult> {
  const n = requiredNote(rawNote);
  if ('ok' in n) return n;
  const now = clockOf(deps);
  const out = await deps.db.transaction(async (tx) => {
    const [req] = await tx.select().from(nameRequests).where(eq(nameRequests.id, id)).for('update');
    if (!req) return NOT_FOUND;
    if (req.status !== 'open') return DECIDED;
    await tx.update(nameRequests).set({ status: 'rejected', decidedBy: actorOf(admin), decidedAt: now, decisionNote: n.note }).where(eq(nameRequests.id, id));
    await adminAudit(tx, now, admin, 'name_reject', req.name, null, { request: id, user: req.userId, note: n.note });
    return { ok: true as const, name: req.name, userId: req.userId };
  });
  if (!out.ok) return out;
  await notifyUser(deps, await ownerEmail(deps, out.userId), nameDecision(out.name, false, n.note));
  return { ok: true };
}

