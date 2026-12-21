import { eq } from 'drizzle-orm';
import { auditLog, users } from '@/db/schema';
import { effectivePodLimit, type Deps, type SessionUser } from '@/lib/pods/service';
import { linkedLogins, type LinkedLogin } from './sign-ins';

/**
 * What Account and data shows the signed-in user about their own account. Never the admin's reasons (ban reason,
 * personal limit reason): those stay in Admin.
 */
export type AccountProfile = {
  id: number;
  login: string;
  /** The address notices go to (from GitHub), or null when GitHub gave none. */
  email: string | null;
  /** ISO times. */
  githubSince: string;
  memberSince: string;
  lastSignIn: string | null;
  banned: boolean;
  notifyHealth: boolean;
  /** The account's pod limit, and whether it is a personal one set by the owner. */
  limit: number;
  personalLimit: boolean;
  /** The sign-in accounts linked to this Podu account, oldest first (the first one made the account). */
  providers: LinkedProvider[];
};

export type LinkedProvider = LinkedLogin;

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** The signed-in user's own account facts, or null when the row is gone (deleted in another tab). */
export async function accountProfile(deps: Pick<Deps, 'db'>, userId: number): Promise<AccountProfile | null> {
  const [u] = await deps.db
    .select({
      id: users.id,
      login: users.login,
      email: users.email,
      ghCreatedAt: users.ghCreatedAt,
      createdAt: users.createdAt,
      lastLoginAt: users.lastLoginAt,
      bannedAt: users.bannedAt,
      notifyHealth: users.notifyHealth,
      podLimit: users.podLimit,
    })
    .from(users)
    .where(eq(users.id, userId));
  if (!u) return null;
  const providers = (await linkedLogins(deps.db, [userId])).get(userId) ?? [];
  return {
    id: u.id,
    login: u.login,
    email: u.email,
    githubSince: u.ghCreatedAt.toISOString(),
    memberSince: u.createdAt.toISOString(),
    lastSignIn: iso(u.lastLoginAt),
    banned: u.bannedAt !== null,
    notifyHealth: u.notifyHealth,
    limit: effectivePodLimit(u),
    personalLimit: u.podLimit !== null,
    providers,
  };
}

export type NotifyResult = { ok: true; notifyHealth: boolean } | { ok: false; status: 404; error: string };

/**
 * Turns health alert emails on or off for the signed-in user (on by default; reminders and decisions
 * always go). A change writes a `notify_settings` audit row with the value before and after; asking for the value it
 * already has changes nothing and writes nothing.
 */
export async function setNotifyHealth(deps: Pick<Deps, 'db' | 'now'>, user: SessionUser, notifyHealth: boolean): Promise<NotifyResult> {
  const now = (deps.now ?? (() => new Date()))();
  return deps.db.transaction(async (tx): Promise<NotifyResult> => {
    const [u] = await tx.select({ notifyHealth: users.notifyHealth }).from(users).where(eq(users.id, user.id)).for('update');
    if (!u) return { ok: false, status: 404, error: 'We could not find your account. Sign out and sign in again.' };
    if (u.notifyHealth === notifyHealth) return { ok: true, notifyHealth };
    await tx.update(users).set({ notifyHealth }).where(eq(users.id, user.id));
    await tx.insert(auditLog).values({
      userId: user.id,
      actor: '@' + user.login,
      action: 'notify_settings',
      podName: null,
      before: { notifyHealth: u.notifyHealth },
      after: { notifyHealth },
      createdAt: now,
    });
    return { ok: true, notifyHealth };
  });
}
