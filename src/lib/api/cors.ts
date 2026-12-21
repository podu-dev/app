import { publicSiteUrl, SITE_URL } from '@/lib/origins';

/**
 * CORS for the APIs the static public site calls from the browser: POST /api/check and POST /api/lookup (www.ts), and
 * the public read-only GET endpoints (public-get.ts). In
 * production only https://www.podu.dev itself; outside production also the configured PUBLIC_SITE_URL origin and
 * http://localhost:<port> (local runs of the static site). No credentials header: those requests never carry cookies.
 * Every response varies on Origin, so a cache never hands one origin's answer to another.
 */

const DEV_ORIGIN = /^http:\/\/localhost(:\d{1,5})?$/;

/** The methods these APIs answer; anything else is 405 with this Allow header. */
export const WWW_ALLOW = 'POST, OPTIONS';

/** The request's Origin when it may call these APIs and read the answer, else null. */
export function allowedOrigin(req: Request): string | null {
  const origin = req.headers.get('origin');
  if (!origin) return null;
  if (origin === SITE_URL) return origin;
  if (process.env.NODE_ENV === 'production') return null;
  if (origin === publicSiteUrl() || DEV_ORIGIN.test(origin)) return origin;
  return null;
}

/**
 * Adds the CORS headers for `req` to `res` (in place) and returns it. `expose`: the response headers the page may read
 * (the POST APIs expose Retry-After, so the site shows how long to wait after a 429); null for none.
 */
export function withCors(req: Request, res: Response, expose: string | null = 'Retry-After'): Response {
  res.headers.append('Vary', 'Origin');
  const origin = allowedOrigin(req);
  if (origin) {
    res.headers.set('Access-Control-Allow-Origin', origin);
    if (expose) res.headers.set('Access-Control-Expose-Headers', expose);
  }
  return res;
}

/** What a preflight allows: the Allow header, the one method, and the request headers (none for a simple GET). */
export type PreflightRule = { allow: string; method: string; headers?: string; expose?: string | null };

/** The answer to a CORS preflight: 204 and no-store. Allow-* headers only for an allowed origin. */
export function preflightFor(req: Request, rule: PreflightRule): Response {
  const res = new Response(null, { status: 204, headers: { Allow: rule.allow, 'Cache-Control': 'no-store' } });
  withCors(req, res, rule.expose ?? null);
  if (res.headers.has('Access-Control-Allow-Origin')) {
    res.headers.set('Access-Control-Allow-Methods', rule.method);
    if (rule.headers) res.headers.set('Access-Control-Allow-Headers', rule.headers);
    res.headers.set('Access-Control-Max-Age', '600');
  }
  return res;
}

/** The preflight of the POST APIs: POST with a JSON body only. */
export function preflight(req: Request): Response {
  return preflightFor(req, { allow: WWW_ALLOW, method: 'POST', headers: 'Content-Type', expose: 'Retry-After' });
}
