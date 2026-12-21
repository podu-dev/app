import { sessionUser } from '@/lib/api/http';
import { getDeps } from '@/lib/deps';
import type { Deps, SignedInUser } from '@/lib/pods/service';
import { hashToken, validateAdminSession, validateAdminSessionHash } from './session';
import { readAdminCookie } from './session-cookie';

/**
 * The one admin check, for authorisation and for display alike (the Admin link, the prelaunch bypass), fresh on every
 * request. True only when ALL hold:
 * - a signed-in session (the JWT) for this user, with the exact account it signed in with (provider and that
 *   provider's account id);
 * - this request carries the admin session cookie;
 * - the cookie is a live admin_sessions row for that same account (12 hours at most, 2 hours idle), and the admins
 *   table has that account for this user (src/lib/admin/session.ts).
 * The Podu user id alone never counts, and neither does a JWT alone: a JWT forged with a leaked AUTH_SECRET has no
 * admin session. Without the cookie nothing touches the database; with it, the session lookup is the only query.
 * users.is_admin is never read.
 */
export async function isAdminUser(deps: Pick<Deps, 'db' | 'now'>, user: SignedInUser | null | undefined): Promise<boolean> {
  if (!user) return false;
  const cookie = await readAdminCookie();
  if (!cookie) return false;
  return validateAdminSession(deps, user, cookie);
}

/** The signed-in admin, or null (isAdminUser). Callers answer null with a 404 so the area is not advertised. */
export async function requireAdmin(): Promise<SignedInUser | null> {
  const user = await sessionUser();
  if (!user) return null;
  return (await isAdminUser(getDeps(), user)) ? user : null;
}

/**
 * requireAdmin, plus the sha-256 of this request's admin session token (admin_sessions.token_hash). Only for a flow
 * that must prove the admin session on a later request that can't carry the SameSite=Strict cookie: the hash goes
 * into a cookie sealed with a server key, never into anything readable or writable by the browser.
 */
export async function requireAdminSession(): Promise<{ user: SignedInUser; sessionHash: string } | null> {
  const user = await sessionUser();
  if (!user) return null;
  const cookie = await readAdminCookie();
  if (!cookie || !(await validateAdminSession(getDeps(), user, cookie))) return null;
  return { user, sessionHash: hashToken(cookie) };
}

/**
 * isAdminUser for a request without the admin cookie: `sessionHash` (taken from a server-sealed value made by
 * requireAdminSession) must be a live admin session of this signed-in user's exact account, by the same rules.
 */
export async function isAdminBySessionHash(deps: Pick<Deps, 'db' | 'now'>, user: SignedInUser | null | undefined, sessionHash: string): Promise<boolean> {
  return validateAdminSessionHash(deps, user, sessionHash);
}
