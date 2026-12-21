import { cookies } from 'next/headers';
import { safeCallback } from '@/lib/auth/callback-url';
import { HOST_PREFIX, secureCookies } from '@/lib/auth/cookies';

/**
 * Why the last sign-in was turned down, carried to /signin in a short-lived cookie instead of the URL (no reasons
 * in query strings). Written by the signIn callback inside Auth.js's callback route (Next adds
 * it to that response), read by the sign-in page, cleared when the next sign-in starts (src/app/(slim)/signin/actions.ts).
 *
 * Over https it is `__Host-podu.signin-notice`. HttpOnly, Path=/, no Domain, one minute. SameSite=Lax, not Strict: the
 * redirect to /signin is the end of a chain that started at the provider's site, and a Strict cookie isn't sent there.
 * Only known codes are written or read back; anything else in the cookie is ignored.
 */

type Env = Record<string, string | undefined>;

export const SIGNIN_NOTICES = ['NoVerifiedEmail', 'RateLimited'] as const;
export type SignInNotice = (typeof SIGNIN_NOTICES)[number];
const isNotice = (v: unknown): v is SignInNotice => typeof v === 'string' && (SIGNIN_NOTICES as readonly string[]).includes(v);

const NAME = 'podu.signin-notice';
export const NOTICE_SECONDS = 60;

export const noticeCookieName = (env: Env = process.env): string => (secureCookies(env) ? `${HOST_PREFIX}${NAME}` : NAME);

export const noticeCookieOptions = (env: Env = process.env) => ({
  httpOnly: true as const,
  secure: secureCookies(env),
  sameSite: 'lax' as const,
  path: '/',
  maxAge: NOTICE_SECONDS,
});

export async function writeSignInNotice(code: SignInNotice): Promise<void> {
  if (!isNotice(code)) return;
  (await cookies()).set(noticeCookieName(), code, noticeCookieOptions());
}

/** The notice this request carries, or null (unknown values count as none). */
export async function readSignInNotice(): Promise<SignInNotice | null> {
  const v = (await cookies()).get(noticeCookieName())?.value;
  return isNotice(v) ? v : null;
}

export async function clearSignInNotice(): Promise<void> {
  (await cookies()).set(noticeCookieName(), '', { ...noticeCookieOptions(), maxAge: 0 });
}

/**
 * Where the refused sign-in was headed: Auth.js's own callback-url cookie, as a safe same-origin path, or null. Lets
 * /signin send the person back there once they sign in again.
 */
export async function readSignInDestination(env: Env = process.env): Promise<string | null> {
  const name = secureCookies(env) ? `${HOST_PREFIX}authjs.callback-url` : 'authjs.callback-url';
  const raw = (await cookies()).get(name)?.value;
  if (!raw) return null;
  let path: string;
  try {
    const base = new URL(env.AUTH_URL ?? 'http://localhost');
    const u = new URL(raw, base);
    if (u.origin !== base.origin) return null;
    path = `${u.pathname}${u.search}`;
  } catch {
    return null;
  }
  const safe = safeCallback(path);
  return safe === path ? safe : null;
}
