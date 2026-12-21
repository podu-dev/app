import { getDeps } from '@/lib/deps';
import { SITE_URL } from '@/lib/origins';
import type { Deps } from '@/lib/pods/service';
import { preflightFor, withCors } from './cors';
import { errorFacts, json } from './http';

/** The methods a public read-only endpoint answers; anything else is 405 with this Allow header. */
export const PUBLIC_GET_ALLOW = 'GET, OPTIONS';
export const PUBLIC_GET_USE_GET = 'Use GET.';

/** One public read-only endpoint for the static public site. */
export type PublicGet = {
  /** A short name for the error log line. */
  name: string;
  /** The body of a 200. Gets the request (for its query string) and the app dependencies. */
  answer: (req: Request, deps: Deps) => Promise<unknown>;
  /** Cache-Control of a 200. */
  cache: string;
  /** What to send when the answer throws (sent with no-store). */
  fallback: { status: number; body: unknown };
  /** Checks the request before answering: a refusal (a bad query string) is sent as is, with no-store. */
  refuse?: (req: Request) => { status: number; body: unknown } | null;
};

const NO_STORE = 'no-store';

/**
 * CORS on a GET answer. In production it always allows www, whatever the request's Origin: the answer is cached by
 * a CDN that may not key on Origin, so a copy cached from a request without Origin must still work for www. The data
 * is public and no credentials are allowed. Outside production the per-origin rule of cors.ts applies (local runs).
 */
function withGetCors(req: Request, res: Response): Response {
  if (process.env.NODE_ENV !== 'production') return withCors(req, res, null);
  res.headers.append('Vary', 'Origin');
  res.headers.set('Access-Control-Allow-Origin', SITE_URL);
  return res;
}

const notAllowed = () => json({ error: PUBLIC_GET_USE_GET }, 405, { Allow: PUBLIC_GET_ALLOW, 'Cache-Control': NO_STORE });

/**
 * The route handlers of a public read-only endpoint that the static public site fetches from the browser. No session,
 * no cookies, no Turnstile: it serves only data that is public anyway. GET first asks `refuse` (if given), then answers
 * with `cache`; when the answer throws (the database is down) it sends `fallback` with no-store and logs the error
 * class and code only, never a message.
 * Every GET and OPTIONS response varies on Origin and never allows credentials. A GET allows origins as withGetCors
 * says; OPTIONS, the preflight for GET, only for an allowed origin (cors.ts). POST, PUT, PATCH and DELETE are 405 with
 * Allow.
 */
export function publicGet(api: PublicGet) {
  async function GET(req: Request): Promise<Response> {
    const refusal = api.refuse?.(req);
    if (refusal) return withGetCors(req, json(refusal.body, refusal.status, { 'Cache-Control': NO_STORE }));
    let res: Response;
    try {
      res = json(await api.answer(req, getDeps()), 200, { 'Cache-Control': api.cache });
    } catch (e) {
      const facts = errorFacts(e);
      console.error('Public API failed', api.name, e instanceof Error ? e.name : 'unknown error', facts.code ?? facts.causeCode ?? '');
      res = json(api.fallback.body, api.fallback.status, { 'Cache-Control': NO_STORE });
    }
    return withGetCors(req, res);
  }
  const OPTIONS = (req: Request) => preflightFor(req, { allow: PUBLIC_GET_ALLOW, method: 'GET' });
  return { GET, OPTIONS, POST: notAllowed, PUT: notAllowed, PATCH: notAllowed, DELETE: notAllowed };
}
