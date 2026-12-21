/**
 * The two origins: the public site (www, static, PUBLIC_SITE_URL) and the dashboard (this app, the AUTH_URL origin).
 * This app is always the dashboard: the public pages live only on the public site (src/middleware.ts sends old links
 * there). On Vercel production both must be set (productionEnvProblem, checked by next.config.ts at build time).
 *
 * Everything here reads the environment on each call and stays free of Node-only imports: the edge middleware uses it.
 * The layout, robots.txt and next.config read it at build time, so changing these variables needs a redeploy.
 */

/** Canonical origin of the public site (Global Constraints). Re-exported by ./seo. */
export const SITE_URL = 'https://www.podu.dev';

/** The dashboard origin when AUTH_URL is unset: local development and tests only (production requires AUTH_URL). */
export const DEV_DASH_ORIGIN = 'http://localhost:3000';

const LOCALHOST = new Set(['localhost', '127.0.0.1']);
// Scheme, host and optional port, an optional trailing slash, nothing else (no user info, path, query or hash).
const BARE_ORIGIN = /^https?:\/\/[a-z0-9.-]+(:\d{1,5})?\/?$/i;

/**
 * The origin of `raw`, or null when it is not a bare https origin (`https://host`, an optional trailing `/`, nothing
 * else). Outside production, `http://localhost:<port>` is accepted too, for local testing with the static site.
 */
export function parseOrigin(raw: string, production = process.env.NODE_ENV === 'production'): string | null {
  if (!BARE_ORIGIN.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol === 'https:') return url.origin;
  if (url.protocol === 'http:' && !production && LOCALHOST.has(url.hostname)) return url.origin;
  return null;
}

/**
 * The public site's origin from PUBLIC_SITE_URL, or null when unset or empty (local runs and tests). A value that isn't
 * a bare https origin throws: a broken setting must fail the build (and every redirect) loudly rather than half-apply.
 */
export function publicSiteUrl(): string | null {
  const raw = process.env.PUBLIC_SITE_URL;
  if (raw === undefined || raw === '') return null;
  const origin = parseOrigin(raw);
  if (!origin) throw new Error('PUBLIC_SITE_URL must be an https origin like https://www.podu.dev (no path, query or hash).');
  return origin;
}

/** Where public pages live: PUBLIC_SITE_URL when set, else SITE_URL. */
export const publicOrigin = (): string => publicSiteUrl() ?? SITE_URL;

/** The AUTH_URL origin when it is an http(s) URL, else null. */
function authOrigin(): URL | null {
  const raw = process.env.AUTH_URL;
  if (!raw) return null;
  try {
    const url = new URL(raw);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url : null;
  } catch {
    return null;
  }
}

/** Where dashboard pages live (sign-in, claim, My Pods, Admin, the report form): the AUTH_URL origin, else localhost. */
export const dashOrigin = (): string => authOrigin()?.origin ?? DEV_DASH_ORIGIN;

/** An absolute dashboard URL for `path` (which starts with `/`). */
export const dashUrl = (path: string): string => `${dashOrigin()}${path}`;

/**
 * The only host the dashboard answers on in production: the AUTH_URL host (e.g. dash.podu.dev), or null.
 * Only on Vercel production builds (VERCEL_ENV=production, read at build time) with an https AUTH_URL on the default
 * port. next.config.ts then sends every request on any other host (the *.vercel.app names, a stray custom domain)
 * there with a 308, same path and query. Preview builds and local runs are never forced.
 */
export function forcedDashHost(): string | null {
  if (process.env.VERCEL_ENV !== 'production') return null;
  const url = authOrigin();
  return url && url.protocol === 'https:' && url.port === '' ? url.hostname : null;
}

/**
 * Why a Vercel production build must not go out, or null when it may (or this isn't a Vercel production build).
 * Production needs PUBLIC_SITE_URL (the public site, where old public paths redirect and CORS points) and an https
 * AUTH_URL (the dashboard origin: sign-in callback, cookies, host lock, email links).
 */
export function productionEnvProblem(env: Record<string, string | undefined> = process.env): string | null {
  if (env.VERCEL_ENV !== 'production') return null;
  const problems: string[] = [];
  const site = env.PUBLIC_SITE_URL ?? '';
  if (!site) problems.push('PUBLIC_SITE_URL is not set (expected https://www.podu.dev)');
  else if (!parseOrigin(site, true)) problems.push('PUBLIC_SITE_URL must be an https origin like https://www.podu.dev');
  let authHttps = false;
  try {
    authHttps = new URL(env.AUTH_URL ?? '').protocol === 'https:';
  } catch {
    authHttps = false;
  }
  if (!authHttps) problems.push('AUTH_URL must be an https URL (expected https://dash.podu.dev)');
  return problems.length ? `Podu production build stopped: ${problems.join('; ')}.` : null;
}
