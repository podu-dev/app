/**
 * Where to send a browser after sign-in: `?callbackUrl=` on /signin, and Auth.js's own redirects. Only a relative path
 * on this origin is kept; anything else becomes My Pods. Pure (no Node or Next imports): the edge middleware uses it.
 */

/** Where a missing or refused callbackUrl goes. */
export const DEFAULT_CALLBACK = '/pods';

/** Longer input is refused outright (no real dashboard path comes close). */
export const CALLBACK_MAX = 2048;

const PROBE_ORIGIN = 'http://callback.invalid';
// C0 controls, DEL and C1 controls. Browsers strip tabs and newlines inside URLs, which turns `/\t/evil` into `//evil`.
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** `raw` percent-decoded until it stops changing (at most 4 rounds), or null when it doesn't decode. */
function fullyDecoded(raw: string): string | null {
  let s = raw;
  for (let i = 0; i < 4; i++) {
    let next: string;
    try {
      next = decodeURIComponent(s);
    } catch {
      return null;
    }
    if (next === s) return s;
    s = next;
  }
  return null; // still changing after 4 rounds: nobody needs that
}

/** True when `path` (lower case) is `base` or below it. */
const under = (path: string, base: string) => path === base || path.startsWith(`${base}/`);

/**
 * A relative same-origin path and query (no fragment) from `raw`, or '/pods'. Refused: anything not starting with a
 * single `/` (absolute and scheme-relative URLs, `javascript:`), backslashes, control characters, the same tricks
 * percent-encoded (`%2F%2F`, `%5C`, double-encoded), /signin itself (a loop), /api/* (not a page) and input longer
 * than CALLBACK_MAX.
 */
export function safeCallback(raw: string | null | undefined): string {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > CALLBACK_MAX) return DEFAULT_CALLBACK;
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\') || CONTROL.test(raw)) return DEFAULT_CALLBACK;
  const decoded = fullyDecoded(raw);
  if (decoded === null || decoded.startsWith('//') || decoded.includes('\\') || CONTROL.test(decoded)) return DEFAULT_CALLBACK;
  let url: URL;
  try {
    url = new URL(raw, PROBE_ORIGIN);
  } catch {
    return DEFAULT_CALLBACK;
  }
  if (url.origin !== PROBE_ORIGIN) return DEFAULT_CALLBACK;
  const path = fullyDecoded(url.pathname)?.toLowerCase();
  if (!path || path.startsWith('//') || under(path, '/signin') || under(path, '/api')) return DEFAULT_CALLBACK;
  return `${url.pathname}${url.search}`;
}

/** The sign-in page that returns to `path` afterwards (an unsafe path returns to My Pods). */
export const signinPath = (path: string): string => `/signin?callbackUrl=${encodeURIComponent(safeCallback(path))}`;

/** "/signin?callbackUrl=<safe path>" exactly (a refused sign-in going back with its destination), normalised; else null. */
function signinWithCallback(path: string): string | null {
  let u: URL;
  try {
    u = new URL(path, PROBE_ORIGIN);
  } catch {
    return null;
  }
  if (u.origin !== PROBE_ORIGIN || u.pathname !== '/signin' || [...u.searchParams.keys()].join() !== 'callbackUrl') return null;
  const cb = u.searchParams.get('callbackUrl') ?? '';
  return safeCallback(cb) === cb ? signinPath(cb) : null;
}

/**
 * Auth.js's `redirect` callback: an absolute URL on `baseUrl`'s origin with a safe path, else `baseUrl` + /pods.
 * `url` may be relative (`/claim?name=x`) or absolute. Plain `/signin` is allowed here (sign-out goes there), unlike
 * as a callbackUrl.
 */
export function sameOriginRedirect(url: string, baseUrl: string): string {
  const origin = new URL(baseUrl).origin;
  let path: string;
  if (url.startsWith('/')) {
    path = url;
  } else {
    let abs: URL;
    try {
      abs = new URL(url);
    } catch {
      return `${origin}${DEFAULT_CALLBACK}`;
    }
    if (abs.origin !== origin) return `${origin}${DEFAULT_CALLBACK}`;
    path = `${abs.pathname}${abs.search}`;
  }
  if (path === '/signin') return `${origin}/signin`;
  const back = signinWithCallback(path);
  if (back) return `${origin}${back}`;
  return `${origin}${safeCallback(path)}`;
}
