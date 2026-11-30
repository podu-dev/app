import { cookies } from 'next/headers';
import { HOST_PREFIX, secureCookies } from '@/lib/auth/cookies';

type Env = Record<string, string | undefined>;

export const ADMIN_SESSION_SECONDS = 12 * 60 * 60;
const SESSION = 'podu.admin-session';
const HINT = 'podu.admin-2fa';
export const HINT_PATH = '/admin';
export const HINT_SECONDS = 24 * 60 * 60;

export const adminCookieName = (env: Env = process.env): string => (secureCookies(env) ? `${HOST_PREFIX}${SESSION}` : SESSION);
export const hintCookieName = (env: Env = process.env): string => (secureCookies(env) ? `__Secure-${HINT}` : HINT);

export type CookieOptions = { httpOnly: true; secure: boolean; sameSite: 'strict'; path: string; maxAge: number };

export const adminCookieOptions = (env: Env = process.env): CookieOptions => ({
  httpOnly: true,
  secure: secureCookies(env),
  sameSite: 'strict',
  path: '/',
  maxAge: ADMIN_SESSION_SECONDS,
});

export const hintCookieOptions = (env: Env = process.env): CookieOptions => ({
  httpOnly: true,
  secure: secureCookies(env),
  sameSite: 'strict',
  path: HINT_PATH,
  maxAge: HINT_SECONDS,
});

const expired = (o: CookieOptions): CookieOptions => ({ ...o, maxAge: 0 });

export async function readAdminCookie(): Promise<string | null> {
  return (await cookies()).get(adminCookieName())?.value ?? null;
}

export async function writeAdminCookie(token: string): Promise<void> {
  (await cookies()).set(adminCookieName(), token, adminCookieOptions());
}

export async function clearAdminCookie(): Promise<void> {
  (await cookies()).set(adminCookieName(), '', expired(adminCookieOptions()));
}

export async function readHintCookie(): Promise<string | null> {
  return (await cookies()).get(hintCookieName())?.value ?? null;
}

export async function writeHintCookie(value: string): Promise<void> {
  (await cookies()).set(hintCookieName(), value, hintCookieOptions());
}

export async function clearHintCookie(): Promise<void> {
  (await cookies()).set(hintCookieName(), '', expired(hintCookieOptions()));
}
