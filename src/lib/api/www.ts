import { z } from 'zod';
import { getDeps } from '@/lib/deps';
import type { Deps } from '@/lib/pods/service';
import { verifyTurnstile, type TurnstileAction } from '@/lib/security/turnstile';
import { allowedOrigin, preflight, withCors, WWW_ALLOW } from './cors';
import { clientIp, fail, guarded, json, parseBody } from './http';
import { limitByIp, type Limit } from './limit';

export const WWW_BLOCKED = 'Request blocked.';
export const WWW_SEND_JSON = 'Send the request as JSON.';
export const WWW_NOT_CONFIRMED = "We couldn't confirm this request came from www.podu.dev. Reload the page and try again.";
export const WWW_UNAVAILABLE = 'Try again in a moment.';
export const WWW_USE_POST = 'Use POST.';

const wwwBody = z.strictObject({ name: z.string().max(1000), token: z.string().max(4096).optional() });

export type WwwApi<T> = {
  action: TurnstileAction;
  limit: Limit;
  prepare: (name: string) => { value: T } | { response: Response };
  answer: (deps: Deps, value: T) => Promise<unknown>;
};

const isJson = (req: Request) => (req.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase() === 'application/json';

const notAllowed = () => json({ error: WWW_USE_POST }, 405, { Allow: WWW_ALLOW, 'Cache-Control': 'no-store' });

export function wwwApi<T>(api: WwwApi<T>) {
  async function POST(req: Request): Promise<Response> {
    const res = await guarded(async () => {
      if (!allowedOrigin(req)) return fail(403, WWW_BLOCKED);
      if (!isJson(req)) return fail(415, WWW_SEND_JSON);
      const deps = getDeps();
      const limited = await limitByIp(deps, req, api.limit);
      if (limited) return limited;
      const body = await parseBody(req, wwwBody);
      if ('response' in body) return body.response;
      const input = api.prepare(body.data.name);
      if ('response' in input) return input.response;
      const human = await verifyTurnstile(body.data.token, clientIp(req), { action: api.action, now: deps.now });
      if (human === 'fail') return fail(403, WWW_NOT_CONFIRMED);
      if (human === 'unavailable') return fail(503, WWW_UNAVAILABLE);
      return json(await api.answer(deps, input.value));
    });
    res.headers.set('Cache-Control', 'no-store');
    return withCors(req, res);
  }
  return { POST, OPTIONS: preflight, GET: notAllowed, PUT: notAllowed, PATCH: notAllowed, DELETE: notAllowed };
}
