export const DEFAULT_CALLBACK = '/pods';

export const CALLBACK_MAX = 2048;

const PROBE_ORIGIN = 'http://callback.invalid';
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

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
  return null;
}

const under = (path: string, base: string) => path === base || path.startsWith(`${base}/`);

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

export const signinPath = (path: string): string => `/signin?callbackUrl=${encodeURIComponent(safeCallback(path))}`;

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
