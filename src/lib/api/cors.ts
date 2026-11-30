import { publicSiteUrl, SITE_URL } from '@/lib/origins';

const DEV_ORIGIN = /^http:\/\/localhost(:\d{1,5})?$/;

export const WWW_ALLOW = 'POST, OPTIONS';

export function allowedOrigin(req: Request): string | null {
  const origin = req.headers.get('origin');
  if (!origin) return null;
  if (origin === SITE_URL) return origin;
  if (process.env.NODE_ENV === 'production') return null;
  if (origin === publicSiteUrl() || DEV_ORIGIN.test(origin)) return origin;
  return null;
}

export function withCors(req: Request, res: Response, expose: string | null = 'Retry-After'): Response {
  res.headers.append('Vary', 'Origin');
  const origin = allowedOrigin(req);
  if (origin) {
    res.headers.set('Access-Control-Allow-Origin', origin);
    if (expose) res.headers.set('Access-Control-Expose-Headers', expose);
  }
  return res;
}

export type PreflightRule = { allow: string; method: string; headers?: string; expose?: string | null };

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

export function preflight(req: Request): Response {
  return preflightFor(req, { allow: WWW_ALLOW, method: 'POST', headers: 'Content-Type', expose: 'Retry-After' });
}
