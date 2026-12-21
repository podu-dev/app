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

/**
 * The body www sends. Strict: any other key is refused. `name` is bounded loosely here (each API owns its own input
 * rules and messages); `token` is the invisible Turnstile token (Cloudflare documents up to 2048 characters).
 */
const wwwBody = z.strictObject({ name: z.string().max(1000), token: z.string().max(4096).optional() });

/** One public-site API: its Turnstile action, its per-IP limit, its input rule and its answer. */
export type WwwApi<T> = {
  action: TurnstileAction;
  limit: Limit;
  /** The input the API works on, or the 400 to send. Runs before Turnstile, so a bad input never spends a token. */
  prepare: (name: string) => { value: T } | { response: Response };
  answer: (deps: Deps, value: T) => Promise<unknown>;
};

const isJson = (req: Request) => (req.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase() === 'application/json';

const notAllowed = () => json({ error: WWW_USE_POST }, 405, { Allow: WWW_ALLOW, 'Cache-Control': 'no-store' });

/**
 * The route handlers of a public-site API. POST only, in this order: Origin (exactly www; 403 without CORS headers
 * otherwise), JSON content type (415), the per-IP limit (429 + Retry-After, counted before the body is read so bad
 * requests count too and Cloudflare is never asked once over), the body (400/413), the API's input rule (400),
 * Turnstile (403 when refused, 503 when Cloudflare can't answer; skipped when TURNSTILE_SECRET is unset), then the
 * answer (200). Every response is no-store and varies on Origin; GET, PUT, PATCH and DELETE are 405 with Allow.
 */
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
