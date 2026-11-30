import type { NextAuthConfig } from 'next-auth';

export function secureCookies(env: Record<string, string | undefined> = process.env): boolean {
  try {
    return new URL(env.AUTH_URL ?? '').protocol === 'https:';
  } catch {
    return false;
  }
}

export const HOST_PREFIX = '__Host-';
const SESSION = 'authjs.session-token';

const AUTH_COOKIES = {
  sessionToken: SESSION,
  callbackUrl: 'authjs.callback-url',
  csrfToken: 'authjs.csrf-token',
  pkceCodeVerifier: 'authjs.pkce.code_verifier',
  state: 'authjs.state',
  nonce: 'authjs.nonce',
  webauthnChallenge: 'authjs.challenge',
} as const;

export function authCookies(env: Record<string, string | undefined> = process.env): NextAuthConfig['cookies'] {
  if (!secureCookies(env)) return undefined;
  const options = { httpOnly: true, sameSite: 'lax' as const, path: '/', secure: true };
  return Object.fromEntries(Object.entries(AUTH_COOKIES).map(([key, name]) => [key, { name: `${HOST_PREFIX}${name}`, options }]));
}

export const sessionCookieName = (env: Record<string, string | undefined> = process.env): string =>
  secureCookies(env) ? `${HOST_PREFIX}${SESSION}` : SESSION;

const SECURE_SESSION = /^__Host-authjs\.session-token(\.\d+)?$/;
const PLAIN_SESSION = /^(__Secure-)?authjs\.session-token(\.\d+)?$/;

export const sessionCookiePattern = (env: Record<string, string | undefined> = process.env): RegExp =>
  secureCookies(env) ? SECURE_SESSION : PLAIN_SESSION;
