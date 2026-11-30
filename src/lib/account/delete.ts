import { and, count, eq } from 'drizzle-orm';
import { admins, auditLog, nameRequests, pods, users } from '@/db/schema';
import { adminAudit, clockOf, err, type AdminResult } from '@/lib/admin/common';
import type { Deps, SessionUser } from '@/lib/pods/service';

export type DeleteBy = { by: 'admin'; admin: SessionUser; note: string } | { by: 'self'; confirm: string };

export const SELF_DELETE_MESSAGES = {
  notFound: 'We could not find your account. Sign out and sign in again.',
  confirm: 'Type your username to confirm.',
  banned: 'A banned account can’t be deleted here. Write to privacy@podu.dev.',
  admin: 'An admin account can’t be deleted here. Write to privacy@podu.dev.',
  hasPods: 'Delete your pods first. A pod that was taken down can’t be deleted; write to privacy@podu.dev.',
} as const;

const ADMIN_MESSAGES = {
  notFound: 'User not found.',
  banned: 'Lift the ban first, with a reason.',
  admin: 'This user is an admin. Only the owner can remove an admin, in the database.',
  hasPods: 'This user still has pods. Release or delete them first.',
} as const;

export async function deleteUserAccount(deps: Pick<Deps, 'db' | 'now'>, userId: number, who: DeleteBy): Promise<AdminResult> {
  const now = clockOf(deps);
  const msg = who.by === 'self' ? SELF_DELETE_MESSAGES : ADMIN_MESSAGES;
  return deps.db.transaction(async (tx): Promise<AdminResult> => {
    const [u] = await tx.select({ id: users.id, login: users.login, bannedAt: users.bannedAt }).from(users).where(eq(users.id, userId)).for('update');
    if (!u) return err(404, msg.notFound);
    if (who.by === 'self') {
      if (who.confirm.trim().toLowerCase() !== u.login.toLowerCase()) return err(400, SELF_DELETE_MESSAGES.confirm);
      if (u.bannedAt) return err(403, SELF_DELETE_MESSAGES.banned);
    } else if (u.bannedAt) {
      return err(409, ADMIN_MESSAGES.banned);
    }
    const [{ a }] = await tx.select({ a: count() }).from(admins).where(eq(admins.userId, userId));
    if (a > 0) return err(who.by === 'self' ? 403 : 409, msg.admin);
    const [{ n }] = await tx.select({ n: count() }).from(pods).where(eq(pods.userId, userId));
    if (n > 0) return err(409, msg.hasPods);
    await tx.delete(nameRequests).where(and(eq(nameRequests.userId, userId), eq(nameRequests.status, 'open')));
    await tx.delete(users).where(eq(users.id, userId));
    const after = { user: userId };
    if (who.by === 'admin') await adminAudit(tx, now, who.admin, 'user_delete', null, null, { ...after, note: who.note });
    else await tx.insert(auditLog).values({ userId, actor: 'self', action: 'user_delete', podName: null, before: null, after, createdAt: now });
    return { ok: true };
  });
}

export async function accountStatus(deps: Pick<Deps, 'db'>, userId: number): Promise<{ banned: boolean } | null> {
  const [u] = await deps.db.select({ bannedAt: users.bannedAt }).from(users).where(eq(users.id, userId));
  return u ? { banned: u.bannedAt !== null } : null;
}
