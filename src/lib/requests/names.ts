import { and, count, desc, eq, gte, or } from 'drizzle-orm';
import { isUniqueViolation } from '@/db/errors';
import { nameRequests, pods, users } from '@/db/schema';
import { adminNameRequest } from '@/lib/mail/templates';
import {
  checkName,
  effectivePodLimit,
  guardUser,
  limitMessage,
  normName,
  type Deps,
  type ServiceError,
  type SessionUser,
} from '@/lib/pods/service';
import type { Db } from '@/db/client';
import { MAX_OPEN_NAME_REQUESTS } from './constants';
import { auditRequest, checkReason, clockOf, decidedSince, err, iso, type RequestStatus, type Tx } from './shared';
import { notifyAdmin } from '@/lib/mail/notify';
import { accountLogin } from '@/lib/account/sign-ins';

export { MAX_OPEN_NAME_REQUESTS };

/** A name request is the name and a reason only: approval creates a reserved pod. */
export type NameRequestInput = { name: string; reason: string };
export type MyNameRequest = { name: string; status: RequestStatus; decisionNote: string | null; createdAt: string; decidedAt: string | null };

const ASKED_BY_SOMEONE = err(409, 'Someone has already asked for this name.');
const ASKED_BY_YOU = err(409, "You've already asked for this name.");

/** One open request per name, at most MAX_OPEN_NAME_REQUESTS open per user. Run before the costly checks and again under the lock. */
async function openRequestProblem(w: Db | Tx, userId: number, name: string): Promise<ServiceError | null> {
  const [held] = await w.select({ userId: nameRequests.userId }).from(nameRequests).where(and(eq(nameRequests.name, name), eq(nameRequests.status, 'open')));
  if (held) return held.userId === userId ? ASKED_BY_YOU : ASKED_BY_SOMEONE;
  const [{ open }] = await w.select({ open: count() }).from(nameRequests).where(and(eq(nameRequests.userId, userId), eq(nameRequests.status, 'open')));
  return open >= MAX_OPEN_NAME_REQUESTS ? err(409, `You have ${MAX_OPEN_NAME_REQUESTS} open requests. Wait for a decision first.`) : null;
}

/** Only names whose check says `request` can be asked for; every other answer becomes the error the user sees. */
async function requestableName(deps: Deps, name: string): Promise<ServiceError | null> {
  const c = await checkName(deps, name);
  switch (c.status) {
    case 'request':
      return null;
    case 'free':
      return err(400, 'That name is free. Claim it now.');
    case 'taken':
      return err(409, 'Taken.');
    default:
      return err(400, c.message ?? "That name isn't allowed.");
  }
}

/**
 * Ask for a request-only name (two letters, generic words) with a reason. The same user checks as a claim
 * (ban, account age, pod limit at request time); one open request per name, at most 3 open per user. No target: an
 * approval creates a reserved pod with a fresh pointing clock, pointed later like any claim. The admin is mailed.
 */
export async function createNameRequest(deps: Deps, user: SessionUser, input: NameRequestInput): Promise<{ ok: true } | ServiceError> {
  const name = normName(input.name);
  const blocked = (await requestableName(deps, name)) ?? (await guardUser(deps, user));
  if (blocked) return blocked;
  const why = checkReason(input.reason);
  if ('ok' in why) return why;
  // Cheap early answer; the locked re-check below (and the unique index) is the real guard.
  const openEarly = await openRequestProblem(deps.db, user.id, name);
  if (openEarly) return openEarly;

  const now = clockOf(deps);
  try {
    const saved = await deps.db.transaction(async (tx) => {
      // The user-row lock serialises one user's requests, so parallel ones can't all pass the counts.
      const [u] = await tx.select({ bannedAt: users.bannedAt, podLimit: users.podLimit }).from(users).where(eq(users.id, user.id)).for('update');
      if (!u || u.bannedAt) return err(403, "Your account can't claim pods.");
      const limit = effectivePodLimit(u);
      const [{ n }] = await tx.select({ n: count() }).from(pods).where(eq(pods.userId, user.id));
      if (n >= limit) return err(403, limitMessage(limit));
      const open = await openRequestProblem(tx, user.id, name);
      if (open) return open;
      await tx.insert(nameRequests).values({ name, userId: user.id, reason: why.reason, status: 'open', createdAt: now });
      await auditRequest(tx, now, user, 'name_request', name, null);
      return { ok: true as const };
    });
    if (!saved.ok) return saved;
  } catch (e) {
    if (isUniqueViolation(e, 'name_requests_one_open')) return ASKED_BY_SOMEONE;
    throw e;
  }
  await notifyAdmin(deps, adminNameRequest(name, await accountLogin(deps.db, user.id, user.login), why.reason));
  return { ok: true };
}

/** The user's name requests: every open one, plus those decided in the last 30 days. Newest first. */
export async function listMyNameRequests(deps: Deps, user: SessionUser): Promise<MyNameRequest[]> {
  const rows = await deps.db
    .select()
    .from(nameRequests)
    .where(and(eq(nameRequests.userId, user.id), or(eq(nameRequests.status, 'open'), gte(nameRequests.decidedAt, decidedSince(clockOf(deps))))))
    .orderBy(desc(nameRequests.createdAt), desc(nameRequests.id));
  return rows.map((r) => ({ name: r.name, status: r.status, decisionNote: r.decisionNote, createdAt: r.createdAt.toISOString(), decidedAt: iso(r.decidedAt) }));
}
