import { getDeps } from '@/lib/deps';
import { SITE_URL } from '@/lib/origins';
import type { Deps } from '@/lib/pods/service';
import { preflightFor, withCors } from './cors';
import { errorFacts, json } from './http';

export const PUBLIC_GET_ALLOW = 'GET, OPTIONS';
export const PUBLIC_GET_USE_GET = 'Use GET.';

export type PublicGet = {
  name: string;
  answer: (req: Request, deps: Deps) => Promise<unknown>;
  cache: string;
  fallback: { status: number; body: unknown };
  refuse?: (req: Request) => { status: number; body: unknown } | null;
};

const NO_STORE = 'no-store';

function withGetCors(req: Request, res: Response): Response {
  if (process.env.NODE_ENV !== 'production') return withCors(req, res, null);
  res.headers.append('Vary', 'Origin');
  res.headers.set('Access-Control-Allow-Origin', SITE_URL);
  return res;
}

const notAllowed = () => json({ error: PUBLIC_GET_USE_GET }, 405, { Allow: PUBLIC_GET_ALLOW, 'Cache-Control': NO_STORE });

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
