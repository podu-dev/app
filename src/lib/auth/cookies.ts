import type { NextAuthConfig } from 'next-auth';

/**
 * Auth.js cookie names (defence against cookie tossing). Every pod is a sibling host under podu.dev, and
 * a sibling may set a cookie with `Domain=podu.dev` and a longer Path. With Auth.js's default names
 * (`__Secure-authjs.session-token`, `authjs.*`) the browser then sends the pod's cookie first and Auth.js keeps the first
 * one of a name: session swap, login CSRF, sign-out. Browsers refuse a `__Host-` cookie that has a Domain attribute, a
 * Path other than `/`, or no Secure flag, so a sibling can never set or shadow these names.
 *
 * Over https (AUTH_URL is an https URL: production and previews) every Auth.js cookie is `__Host-authjs.<name>`,
 * Secure, HttpOnly, SameSite=Lax, Path=/, no Domain (Auth.js's own max ages stay). Local http keeps the plain default
 * names. The middleware counts only the session name for the current mode (sessionCookiePattern).
 *
 * Edge-safe: no Node-only imports (the middleware uses it). Reads the environment on each call.
 */

/** Whether the dashboard runs over https: AUTH_URL is an https URL. */
export function secureCookies(env: Record<string, string | undefined> = process.env): boolean {
  try {
    return new URL(env.AUTH_URL ?? '').protocol === 'https:';
  } catch {
    return false;
  }
}

export const HOST_PREFIX = '__Host-';
const SESSION = 'authjs.session-token';

// Every cookie Auth.js (@auth/core defaultCookies) can set, with its base name.
const AUTH_COOKIES = {
  sessionToken: SESSION,
  callbackUrl: 'authjs.callback-url',
  csrfToken: 'authjs.csrf-token',
  pkceCodeVerifier: 'authjs.pkce.code_verifier',
  state: 'authjs.state',
  nonce: 'authjs.nonce',
  webauthnChallenge: 'authjs.challenge',
} as const;

/**
 * The `cookies` option for authConfig: over https all names `__Host-` prefixed with host-only, Secure options;
 * undefined over http (Auth.js defaults: plain names).
 */
export function authCookies(env: Record<string, string | undefined> = process.env): NextAuthConfig['cookies'] {
  if (!secureCookies(env)) return undefined;
  const options = { httpOnly: true, sameSite: 'lax' as const, path: '/', secure: true };
  return Object.fromEntries(Object.entries(AUTH_COOKIES).map(([key, name]) => [key, { name: `${HOST_PREFIX}${name}`, options }]));
}

/** The session cookie name for the current mode. */
export const sessionCookieName = (env: Record<string, string | undefined> = process.env): string =>
  secureCookies(env) ? `${HOST_PREFIX}${SESSION}` : SESSION;

const SECURE_SESSION = /^__Host-authjs\.session-token(\.\d+)?$/;
const PLAIN_SESSION = /^(__Secure-)?authjs\.session-token(\.\d+)?$/;

/**
 * Names that count as a session cookie (also chunked: `.0`, `.1`, …). Over https only the `__Host-` name, so a tossed
 * `__Secure-authjs.session-token` or `authjs.session-token` is not a session. Over http (local) the plain name, and
 * the `__Secure-` name Auth.js picks for an https request when AUTH_URL is unset.
 */
export const sessionCookiePattern = (env: Record<string, string | undefined> = process.env): RegExp =>
  secureCookies(env) ? SECURE_SESSION : PLAIN_SESSION;
