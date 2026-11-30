export const SITE_URL = 'https://www.podu.dev';

export const DEV_DASH_ORIGIN = 'http://localhost:3000';

const LOCALHOST = new Set(['localhost', '127.0.0.1']);
const BARE_ORIGIN = /^https?:\/\/[a-z0-9.-]+(:\d{1,5})?\/?$/i;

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

export function publicSiteUrl(): string | null {
  const raw = process.env.PUBLIC_SITE_URL;
  if (raw === undefined || raw === '') return null;
  const origin = parseOrigin(raw);
  if (!origin) throw new Error('PUBLIC_SITE_URL must be an https origin like https://www.podu.dev (no path, query or hash).');
  return origin;
}

export const publicOrigin = (): string => publicSiteUrl() ?? SITE_URL;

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

export const dashOrigin = (): string => authOrigin()?.origin ?? DEV_DASH_ORIGIN;

export const dashUrl = (path: string): string => `${dashOrigin()}${path}`;

export function forcedDashHost(): string | null {
  if (process.env.VERCEL_ENV !== 'production') return null;
  const url = authOrigin();
  return url && url.protocol === 'https:' && url.port === '' ? url.hostname : null;
}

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
