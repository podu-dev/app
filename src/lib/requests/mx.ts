import { and, desc, eq, gte, or } from 'drizzle-orm';
import { isUniqueViolation } from '@/db/errors';
import { mxRequests, pods, users } from '@/db/schema';
import { adminMxRequest } from '@/lib/mail/templates';
import { notifyAdmin } from '@/lib/mail/notify';
import { validateRecords, type MxEntry, type PodRecords } from '@/lib/pods/records';
import { normName, type Deps, type ServiceError, type SessionUser } from '@/lib/pods/service';
import { canonicalHost, validateMx } from '@/lib/pods/validate';
import { checkProviderName, MX_NEEDS_SERVER, onARecords } from './mx-rules';
import { auditRequest, checkReason, clockOf, decidedSince, err, iso, OPEN_EXISTS, podProblem, type RequestStatus } from './shared';
import { accountLogin } from '@/lib/account/sign-ins';

export type MxRequestInput = { podName: string; mailServers: MxEntry[]; provider: string; reason: string };
export type MyMxRequest = {
  podName: string;
  mailServers: MxEntry[];
  provider: string;
  status: RequestStatus;
  decisionNote: string | null;
  createdAt: string;
  decidedAt: string | null;
};

/** The pod's records with these MX entries next to its A records, or the rule they break. Shared with the approval. */
export function withMx(records: PodRecords, mailServers: MxEntry[]): { ok: true; records: PodRecords } | { ok: false; error: string } {
  const next: PodRecords = { ...records, '@': { ...records['@'], MX: mailServers } };
  const v = validateRecords(next);
  return v.ok ? { ok: true, records: next } : v;
}

/**
 * Email (MX) records only after an admin approves a request, checked by hand. The owner of a
 * pod on A records asks with 1–5 mail servers (the same rules as pod MX records), the provider and a reason. One open
 * request per pod; the same ban and pod-state checks as an NS request. A pod that already has MX may ask for different
 * mail servers. The admin is mailed; the pod keeps its records until an admin approves.
 */
export async function createMxRequest(deps: Deps, user: SessionUser, input: MxRequestInput): Promise<{ ok: true } | ServiceError> {
  const [u] = await deps.db.select({ bannedAt: users.bannedAt }).from(users).where(eq(users.id, user.id));
  if (!u || u.bannedAt) return err(403, "Your account can't send requests.");
  const podName = normName(input.podName);
  const [pod] = await deps.db.select().from(pods).where(eq(pods.name, podName));
  const problem = podProblem(pod, user);
  if (problem) return problem;
  if (!onARecords(pod)) return err(400, MX_NEEDS_SERVER);

  // The raw list first so its messages (count, IP, duplicates) win, then the canonical form is stored.
  const raw = validateMx(input.mailServers);
  if (!raw.ok) return err(400, raw.error);
  const mailServers = input.mailServers.map((m) => ({ priority: m.priority, host: canonicalHost(m.host) }));
  const built = withMx(pod.records, mailServers);
  if (!built.ok) return err(400, built.error);
  const named = checkProviderName(input.provider);
  if (!named.ok) return err(400, named.error);
  const why = checkReason(input.reason);
  if ('ok' in why) return why;

  const now = clockOf(deps);
  try {
    const saved = await deps.db.transaction(async (tx) => {
      // Re-read under a row lock: a takedown, delete or move off A records that landed meanwhile wins.
      const [locked] = await tx.select({ userId: pods.userId, status: pods.status, host: pods.host, records: pods.records }).from(pods).where(eq(pods.id, pod.id)).for('update');
      const lockedProblem = podProblem(locked, user);
      if (lockedProblem) return lockedProblem;
      if (!onARecords(locked)) return err(400, MX_NEEDS_SERVER);
      const [open] = await tx.select({ id: mxRequests.id }).from(mxRequests).where(and(eq(mxRequests.podId, pod.id), eq(mxRequests.status, 'open')));
      if (open) return OPEN_EXISTS;
      await tx.insert(mxRequests).values({ podId: pod.id, mailServers, provider: named.provider, reason: why.reason, status: 'open', createdAt: now });
      await auditRequest(tx, now, user, 'mx_request', podName, { mailServers, provider: named.provider });
      return { ok: true as const };
    });
    if (!saved.ok) return saved;
  } catch (e) {
    if (isUniqueViolation(e, 'mx_requests_one_open')) return OPEN_EXISTS;
    throw e;
  }
  await notifyAdmin(deps, adminMxRequest(podName, await accountLogin(deps.db, user.id, user.login), named.provider, mailServers, why.reason));
  return { ok: true };
}

/** The user's MX requests: every open one, plus those decided in the last 30 days. Newest first. */
export async function listMyMxRequests(deps: Deps, user: SessionUser): Promise<MyMxRequest[]> {
  const rows = await deps.db
    .select({ podName: pods.name, r: mxRequests })
    .from(mxRequests)
    .innerJoin(pods, eq(pods.id, mxRequests.podId))
    .where(and(eq(pods.userId, user.id), or(eq(mxRequests.status, 'open'), gte(mxRequests.decidedAt, decidedSince(clockOf(deps))))))
    .orderBy(desc(mxRequests.createdAt), desc(mxRequests.id));
  return rows.map(({ podName, r }) => ({
    podName,
    mailServers: r.mailServers,
    provider: r.provider,
    status: r.status,
    decisionNote: r.decisionNote,
    createdAt: r.createdAt.toISOString(),
    decidedAt: iso(r.decidedAt),
  }));
}
