import { and, desc, eq, gte, or } from 'drizzle-orm';
import { isUniqueViolation } from '@/db/errors';
import { nsRequests, pods, users } from '@/db/schema';
import { adminNsRequest } from '@/lib/mail/templates';
import { resolves } from '@/lib/net/doh';
import { canonicalHost, validateNameservers } from '@/lib/pods/validate';
import { normName, type Deps, type ServiceError, type SessionUser } from '@/lib/pods/service';
import { auditRequest, checkReason, clockOf, decidedSince, err, iso, OPEN_EXISTS, podProblem, type RequestStatus } from './shared';
import { notifyAdmin } from '@/lib/mail/notify';
import { accountLogin } from '@/lib/account/sign-ins';

export type NsRequestInput = { podName: string; nameservers: string[]; reason: string };
export type MyNsRequest = {
  podName: string;
  nameservers: string[];
  status: RequestStatus;
  decisionNote: string | null;
  createdAt: string;
  decidedAt: string | null;
};

/**
 * The owner of a pod asks for its own nameservers. Nameservers are normalised before they are
 * validated and stored, each must resolve (DoH, injected), one open request per pod. A pod already on NS may ask for
 * different nameservers. The admin is mailed; the pod keeps its records until an admin approves.
 */
export async function createNsRequest(
  deps: Deps,
  user: SessionUser,
  input: NsRequestInput,
  resolveImpl: (host: string) => Promise<boolean> = (h) => resolves(h),
): Promise<{ ok: true } | ServiceError> {
  const [u] = await deps.db.select({ bannedAt: users.bannedAt }).from(users).where(eq(users.id, user.id));
  if (!u || u.bannedAt) return err(403, "Your account can't send requests.");
  const podName = normName(input.podName);
  const [pod] = await deps.db.select().from(pods).where(eq(pods.name, podName));
  const problem = podProblem(pod, user);
  if (problem) return problem;

  const nameservers = input.nameservers.map(canonicalHost);
  const valid = validateNameservers(nameservers);
  if (!valid.ok) return err(400, valid.error);
  const why = checkReason(input.reason);
  if ('ok' in why) return why;
  // Cheap early answer before the DoH lookups; the unique index on open requests is the real guard.
  const [open] = await deps.db.select({ id: nsRequests.id }).from(nsRequests).where(and(eq(nsRequests.podId, pod.id), eq(nsRequests.status, 'open')));
  if (open) return OPEN_EXISTS;
  const found = await Promise.all(nameservers.map((h) => resolveImpl(h)));
  const missing = nameservers.find((_, i) => !found[i]);
  if (missing) return err(400, `We couldn't find ${missing}. Check the spelling.`);

  const now = clockOf(deps);
  try {
    const saved = await deps.db.transaction(async (tx) => {
      // Re-read under a row lock: a takedown or delete that landed meanwhile wins.
      const [locked] = await tx.select({ userId: pods.userId, status: pods.status }).from(pods).where(eq(pods.id, pod.id)).for('update');
      const lockedProblem = podProblem(locked, user);
      if (lockedProblem) return lockedProblem;
      await tx.insert(nsRequests).values({ podId: pod.id, nameservers, reason: why.reason, status: 'open', createdAt: now });
      await auditRequest(tx, now, user, 'ns_request', podName, { nameservers });
      return { ok: true as const };
    });
    if (!saved.ok) return saved;
  } catch (e) {
    if (isUniqueViolation(e, 'ns_requests_one_open')) return OPEN_EXISTS;
    throw e;
  }
  await notifyAdmin(deps, adminNsRequest(podName, await accountLogin(deps.db, user.id, user.login), nameservers, why.reason));
  return { ok: true };
}

/** The user's NS requests: every open one, plus those decided in the last 30 days. Newest first. */
export async function listMyNsRequests(deps: Deps, user: SessionUser): Promise<MyNsRequest[]> {
  const rows = await deps.db
    .select({ podName: pods.name, r: nsRequests })
    .from(nsRequests)
    .innerJoin(pods, eq(pods.id, nsRequests.podId))
    .where(and(eq(pods.userId, user.id), or(eq(nsRequests.status, 'open'), gte(nsRequests.decidedAt, decidedSince(clockOf(deps))))))
    .orderBy(desc(nsRequests.createdAt), desc(nsRequests.id));
  return rows.map(({ podName, r }) => ({
    podName,
    nameservers: r.nameservers,
    status: r.status,
    decisionNote: r.decisionNote,
    createdAt: r.createdAt.toISOString(),
    decidedAt: iso(r.decidedAt),
  }));
}
