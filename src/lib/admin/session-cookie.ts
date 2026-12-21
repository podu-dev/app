import { cookies } from 'next/headers';
import { HOST_PREFIX, secureCookies } from '@/lib/auth/cookies';

/**
 * The two Admin cookies, read and written through Next's request cookies (route handlers, server actions and server
 * components read them; route handlers and server actions write them, and Next adds what they wrote to the response).
 *
 * The admin session cookie holds a random token whose sha-256 is an admin_sessions row (src/lib/admin/session.ts).
 * Over https (AUTH_URL https) it is `__Host-podu.admin-session`: a sibling host under podu.dev can neither set nor
 * shadow it. HttpOnly, Secure over https, SameSite=Strict, Path=/, no Domain, 12 hours.
 *
 * The two-factor hint cookie is set only when an admin account signed in while its provider said two-factor authentication
 * was off. Its Path is /admin, so the browser sends it only to Admin pages; its value is bound to that one sign-in
 * account (src/lib/admin/two-factor-hint.ts). It can't be `__Host-` (that needs Path=/), so over https it is
 * `__Secure-`.
 */

type Env = Record<string, string | undefined>;

export const ADMIN_SESSION_SECONDS = 12 * 60 * 60;
const SESSION = 'podu.admin-session';
const HINT = 'podu.admin-2fa';
export const HINT_PATH = '/admin';
export const HINT_SECONDS = 24 * 60 * 60;

export const adminCookieName = (env: Env = process.env): string => (secureCookies(env) ? `${HOST_PREFIX}${SESSION}` : SESSION);
export const hintCookieName = (env: Env = process.env): string => (secureCookies(env) ? `__Secure-${HINT}` : HINT);

export type CookieOptions = { httpOnly: true; secure: boolean; sameSite: 'strict'; path: string; maxAge: number };

/** The admin session cookie's attributes (never a Domain). */
export const adminCookieOptions = (env: Env = process.env): CookieOptions => ({
  httpOnly: true,
  secure: secureCookies(env),
  sameSite: 'strict',
  path: '/',
  maxAge: ADMIN_SESSION_SECONDS,
});

/** The two-factor hint cookie's attributes (never a Domain). */
export const hintCookieOptions = (env: Env = process.env): CookieOptions => ({
  httpOnly: true,
  secure: secureCookies(env),
  sameSite: 'strict',
  path: HINT_PATH,
  maxAge: HINT_SECONDS,
});

const expired = (o: CookieOptions): CookieOptions => ({ ...o, maxAge: 0 });

/** The admin session cookie this request carries, or null. */
export async function readAdminCookie(): Promise<string | null> {
  return (await cookies()).get(adminCookieName())?.value ?? null;
}

export async function writeAdminCookie(token: string): Promise<void> {
  (await cookies()).set(adminCookieName(), token, adminCookieOptions());
}

export async function clearAdminCookie(): Promise<void> {
  (await cookies()).set(adminCookieName(), '', expired(adminCookieOptions()));
}

/** The two-factor hint cookie this request carries (only Admin pages get it), or null. */
export async function readHintCookie(): Promise<string | null> {
  return (await cookies()).get(hintCookieName())?.value ?? null;
}

export async function writeHintCookie(value: string): Promise<void> {
  (await cookies()).set(hintCookieName(), value, hintCookieOptions());
}

export async function clearHintCookie(): Promise<void> {
  (await cookies()).set(hintCookieName(), '', expired(hintCookieOptions()));
}
