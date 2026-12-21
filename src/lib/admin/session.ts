import { createHash, randomBytes } from 'node:crypto';
import { and, eq, gt, lt, or, sql } from 'drizzle-orm';
import { adminSessions, admins, auditLog } from '@/db/schema';
import { PROVIDER_LABELS, type ProviderId } from '@/lib/auth/provider-ids';
import { notifyUser } from '@/lib/mail/notify';
import { adminSignIn } from '@/lib/mail/templates';
import type { Deps, SignedInUser } from '@/lib/pods/service';
import { clockOf } from './common';
import { isTokenHash } from './token-hash';

/**
 * Server-side admin sessions. A signed session (the JWT) is never enough for Admin on its own: a leaked AUTH_SECRET can
 * forge one for any user. Admin also needs this random cookie token, whose sha-256 is an admin_sessions row for the
 * exact account the JWT says it signed in with, and an admins row for that account and user.
 *
 * - Made only at sign-in (src/lib/auth/config.ts, after the session itself was issued), only for an account in
 *   admins, and never when the provider (GitHub or GitLab) says two-factor authentication is off. Every sign-in of an
 *   admins account ends all that account's earlier sessions, in every browser, whether or not a new one is made.
 * - One live session per admins account: signing in again elsewhere ends the earlier one.
 * - 12 hours at most, ended after 2 hours without use. last_seen_at moves at most once a minute.
 * - The database keeps only the hash; the token exists only in the browser's cookie.
 * - Ended by sign-out, by deleting the row, or by deleting the admins row (cascade).
 * - Every new session mails Podu's own address and writes an audit row (no IP address is kept).
 */

export const ADMIN_SESSION_MS = 12 * 60 * 60_000;
export const ADMIN_IDLE_MS = 2 * 60 * 60_000;
const BUMP_MS = 60_000;
/** Where the new-session alert goes. */
export const ADMIN_ALERT_TO = 'hello@podu.dev';

/** 32 random bytes as base64url: always 43 characters of this alphabet. */
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export const hashToken = (token: string): string => createHash('sha256').update(token, 'utf8').digest('hex');
const newToken = (): string => randomBytes(32).toString('base64url');
const ts = (d: Date) => sql`${d.toISOString()}::timestamptz`;

/**
 * The account that just signed in (`login`: its own login at that provider), plus its provider's two-factor answer
 * when it gave one.
 */
export type AdminSignIn = { userId: number; provider: ProviderId; providerAccountId: string; login: string; twoFactor?: boolean };
export type CreateResult = { ok: true; token: string } | { ok: false; reason: 'not-admin' | 'two-factor-off' };

type SessionDeps = Pick<Deps, 'db' | 'mailer' | 'now'>;

/**
 * A new admin session for this sign-in, or the reason there is none. Nothing is written for an account outside admins.
 * For an admins account, every earlier session of that exact account (provider + provider account id) is deleted
 * first, also when the sign-in is refused for two-factor off. This is done by the account, not by the browser's
 * cookie: the sign-in callback is a cross-site request, so the SameSite=Strict admin cookie never arrives with it.
 * It ends that admin's sessions in other browsers too, which is intended (a new sign-in is the only live one).
 */
export async function createAdminSession(deps: SessionDeps, a: AdminSignIn): Promise<CreateResult> {
  const now = clockOf(deps);
  const [admin] = await deps.db
    .select({ userId: admins.userId })
    .from(admins)
    .where(and(eq(admins.provider, a.provider), eq(admins.providerAccountId, a.providerAccountId), eq(admins.userId, a.userId)));
  if (!admin) return { ok: false, reason: 'not-admin' };
  if (a.twoFactor === false) {
    await deps.db.delete(adminSessions).where(sessionsOf(a));
    return { ok: false, reason: 'two-factor-off' };
  }

  const token = newToken();
  const twoFactor = a.twoFactor === true ? 'on' : 'not_reported';
  await deps.db.transaction(async (tx) => {
    await tx.delete(adminSessions).where(sessionsOf(a));
    await tx.insert(adminSessions).values({
      tokenHash: hashToken(token),
      provider: a.provider,
      providerAccountId: a.providerAccountId,
      createdAt: now,
      lastSeenAt: now,
      expiresAt: new Date(now.getTime() + ADMIN_SESSION_MS),
    });
    await tx.insert(auditLog).values({ userId: a.userId, actor: '@' + a.login, action: 'admin_sign_in', podName: null, before: null, after: { provider: a.provider, twoFactor }, createdAt: now });
  });
  // Never fails the sign-in: notifyUser logs a failed send.
  await notifyUser(deps, ADMIN_ALERT_TO, adminSignIn(PROVIDER_LABELS[a.provider], a.login, now, twoFactor === 'not_reported'));
  return { ok: true, token };
}

/** Every session row of this exact sign-in account. */
const sessionsOf = (a: Pick<AdminSignIn, 'provider' | 'providerAccountId'>) => and(eq(adminSessions.provider, a.provider), eq(adminSessions.providerAccountId, a.providerAccountId));

/** Rows past their 12 hours or idle for 2 hours. */
const stale = (now: Date) => or(lt(adminSessions.expiresAt, ts(now)), lt(adminSessions.lastSeenAt, ts(new Date(now.getTime() - ADMIN_IDLE_MS))));

/**
 * True only when `cookie` is a live admin session of the very account this signed-in user's session was made with, and
 * that account is still in admins for this user. One query; a second only to move last_seen_at (at most once a minute).
 */
export async function validateAdminSession(deps: Pick<Deps, 'db' | 'now'>, user: SignedInUser | null | undefined, cookie: string | null | undefined): Promise<boolean> {
  if (typeof cookie !== 'string' || !TOKEN_RE.test(cookie)) return false;
  return validateAdminSessionHash(deps, user, hashToken(cookie));
}

/**
 * validateAdminSession for a session named by its token hash instead of the cookie: the same rules (this exact account,
 * its admins row for this user, 12 hours at most, 2 hours idle) and the same last_seen_at move. For a request that
 * can't carry the SameSite=Strict cookie but holds the hash sealed by Podu while it could (the Microsoft sign-in's
 * return, src/app/api/admin/mail/callback/route.ts). Never take the hash from anything a browser can write.
 */
export async function validateAdminSessionHash(deps: Pick<Deps, 'db' | 'now'>, user: SignedInUser | null | undefined, hash: string | null | undefined): Promise<boolean> {
  if (!user || !isTokenHash(hash)) return false;
  const now = clockOf(deps);
  const [row] = await deps.db
    .select({ due: sql<boolean>`${adminSessions.lastSeenAt} < ${ts(new Date(now.getTime() - BUMP_MS))}` })
    .from(adminSessions)
    .innerJoin(admins, and(eq(admins.provider, adminSessions.provider), eq(admins.providerAccountId, adminSessions.providerAccountId)))
    .where(
      and(
        eq(adminSessions.tokenHash, hash),
        eq(adminSessions.provider, user.provider),
        eq(adminSessions.providerAccountId, user.providerAccountId),
        eq(admins.userId, user.id),
        gt(adminSessions.expiresAt, ts(now)),
        gt(adminSessions.lastSeenAt, ts(new Date(now.getTime() - ADMIN_IDLE_MS))),
      ),
    );
  if (!row) return false;
  if (row.due) await deps.db.update(adminSessions).set({ lastSeenAt: now }).where(eq(adminSessions.tokenHash, hash));
  return true;
}

/** Deletes the session this cookie names, if any. */
export async function endAdminSession(deps: Pick<Deps, 'db'>, cookie: string | null | undefined): Promise<void> {
  if (typeof cookie !== 'string' || !TOKEN_RE.test(cookie)) return;
  await deps.db.delete(adminSessions).where(eq(adminSessions.tokenHash, hashToken(cookie)));
}

/** For the prune cron: every expired or idle session (a bounded batch is the caller's business). */
export const staleAdminSessions = stale;
