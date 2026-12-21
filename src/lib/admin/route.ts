import { z } from 'zod';
import { csrfBlock, fail, guarded, json, parseBody } from '@/lib/api/http';
import { ADMIN_WRITES, limitByUser } from '@/lib/api/limit';
import { getDeps } from '@/lib/deps';
import { NAME_RE } from '@/lib/pods/policy';
import type { Deps, SessionUser } from '@/lib/pods/service';
import type { AdminResult } from './common';
import { requireAdmin } from './guard';

export const NOT_FOUND_BODY = { error: 'Not found.' };
const notFound = () => json(NOT_FOUND_BODY, 404);
const ID_RE = /^[1-9][0-9]{0,15}$/;

/** A positive integer route id, or null. */
export const routeId = (raw: string): number | null => (ID_RE.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : null);
/** A pod name route segment, normalised, or null. */
export const routeName = (raw: string): string | null => {
  const n = raw.trim().toLowerCase();
  return NAME_RE.test(n) ? n : null;
};

type Ctx<P> = { params: Promise<P> };
type Run<S extends z.ZodType, P> = (deps: Deps, admin: SessionUser, body: z.infer<S>, params: P) => Promise<AdminResult<object> | null>;

/**
 * Every admin write route: 404 for anyone who isn't an admin (checked first, so the area is not
 * advertised), then the same-origin JSON CSRF check, the per-admin limit (ADMIN_WRITES, 429 with Retry-After), the
 * size-capped zod body, and `guarded` for anything unexpected.
 * `run` returns null for a bad route parameter (404). Success answers 200 with the result minus `ok`; a refusal
 * answers { error } with its status, plus `fields` when it has them.
 */
export function adminAction<S extends z.ZodType, P>(schema: S, run: Run<S, P>) {
  return (req: Request, ctx: Ctx<P>) =>
    guarded(async () => {
      const admin = await requireAdmin();
      if (!admin) return notFound();
      const blocked = csrfBlock(req, { json: true });
      if (blocked) return blocked;
      const deps = getDeps();
      const limited = await limitByUser(deps, admin.id, ADMIN_WRITES);
      if (limited) return limited;
      const parsed = await parseBody(req, schema);
      if ('response' in parsed) return parsed.response;
      const r = await run(deps, admin, parsed.data, await ctx.params);
      if (!r) return notFound();
      if (!r.ok) return r.fields ? json({ error: r.error, fields: r.fields }, r.status) : fail(r.status, r.error);
      const { ok, ...rest } = r;
      return json({ ok, ...rest });
    });
}

/**
 * A method an admin route doesn't support: 404 for anyone who isn't an admin (as for every admin route), 405 for an
 * admin. Export it for the other methods so the route answers nothing different to outsiders.
 */
export const adminOnlyMethod = () =>
  guarded(async () => ((await requireAdmin()) ? fail(405, 'Method not allowed.') : notFound()));

// Loose bounds: the services own the rules (note 3–500, reason 3–200) and their messages.
const text = z.string().max(2000);
export const noteBody = z.object({ note: text.optional() });
export const requiredNoteBody = z.object({ note: text });
export const takedownBody = z.object({ note: text, ban: z.boolean().optional() });
export const limitBody = z.object({ limit: z.number().nullable(), reason: text });
export const emptyBody = z.object({});
