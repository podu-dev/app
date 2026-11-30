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

export type NameRequestInput = { name: string; reason: string };
export type MyNameRequest = { name: string; status: RequestStatus; decisionNote: string | null; createdAt: string; decidedAt: string | null };

const ASKED_BY_SOMEONE = err(409, 'Someone has already asked for this name.');
const ASKED_BY_YOU = err(409, "You've already asked for this name.");

async function openRequestProblem(w: Db | Tx, userId: number, name: string): Promise<ServiceError | null> {
  const [held] = await w.select({ userId: nameRequests.userId }).from(nameRequests).where(and(eq(nameRequests.name, name), eq(nameRequests.status, 'open')));
  if (held) return held.userId === userId ? ASKED_BY_YOU : ASKED_BY_SOMEONE;
  const [{ open }] = await w.select({ open: count() }).from(nameRequests).where(and(eq(nameRequests.userId, userId), eq(nameRequests.status, 'open')));
  return open >= MAX_OPEN_NAME_REQUESTS ? err(409, `You have ${MAX_OPEN_NAME_REQUESTS} open requests. Wait for a decision first.`) : null;
}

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

export async function createNameRequest(deps: Deps, user: SessionUser, input: NameRequestInput): Promise<{ ok: true } | ServiceError> {
  const name = normName(input.name);
  const blocked = (await requestableName(deps, name)) ?? (await guardUser(deps, user));
  if (blocked) return blocked;
  const why = checkReason(input.reason);
  if ('ok' in why) return why;
  const openEarly = await openRequestProblem(deps.db, user.id, name);
  if (openEarly) return openEarly;

  const now = clockOf(deps);
  try {
    const saved = await deps.db.transaction(async (tx) => {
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

export async function listMyNameRequests(deps: Deps, user: SessionUser): Promise<MyNameRequest[]> {
  const rows = await deps.db
    .select()
    .from(nameRequests)
    .where(and(eq(nameRequests.userId, user.id), or(eq(nameRequests.status, 'open'), gte(nameRequests.decidedAt, decidedSince(clockOf(deps))))))
    .orderBy(desc(nameRequests.createdAt), desc(nameRequests.id));
  return rows.map((r) => ({ name: r.name, status: r.status, decisionNote: r.decisionNote, createdAt: r.createdAt.toISOString(), decidedAt: iso(r.decidedAt) }));
}
