import { eq } from 'drizzle-orm';
import { auditLog, users } from '@/db/schema';
import { cleanText } from '@/lib/text';
import type { Deps, SessionUser } from './service';

export const POD_LIMIT_MAX = 100;
const REASON_MIN = 3;
const REASON_MAX = 200;

export type SetPodLimitResult = { ok: true } | { ok: false; status: 400 | 404; error: string };

export async function setPodLimit(
  deps: Pick<Deps, 'db' | 'now'>,
  admin: SessionUser,
  userId: number,
  limit: number | null,
  reason: string,
): Promise<SetPodLimitResult> {
  if (limit !== null && (!Number.isInteger(limit) || limit < 0 || limit > POD_LIMIT_MAX)) {
    return { ok: false, status: 400, error: `The pod limit must be a whole number from 0 to ${POD_LIMIT_MAX}, or the default.` };
  }
  const why = cleanText(reason);
  if (why.length < REASON_MIN || why.length > REASON_MAX) {
    return { ok: false, status: 400, error: `Give a reason of ${REASON_MIN} to ${REASON_MAX} characters.` };
  }
  const now = (deps.now ?? (() => new Date()))();
  return deps.db.transaction(async (tx) => {
    const [u] = await tx.select({ podLimit: users.podLimit }).from(users).where(eq(users.id, userId)).for('update');
    if (!u) return { ok: false, status: 404, error: 'User not found.' } as const;
    await tx
      .update(users)
      .set({ podLimit: limit, podLimitReason: limit === null ? null : why })
      .where(eq(users.id, userId));
    await tx.insert(auditLog).values({
      userId: admin.id,
      actor: '@' + admin.login,
      action: 'set_limit',
      podName: null,
      before: { podLimit: u.podLimit },
      after: { podLimit: limit, reason: why, user: userId },
      createdAt: now,
    });
    return { ok: true } as const;
  });
}
