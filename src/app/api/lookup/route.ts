import { lookupPod } from '@/lib/pods/lookup';
import { fail } from '@/lib/api/http';
import type { Limit } from '@/lib/api/limit';
import { wwwApi } from '@/lib/api/www';
import { LOOKUP_MAX_INPUT, lookupName } from '@/content/site/lookup/lookup-name';

export const dynamic = 'force-dynamic';

// A lookup runs a few queries and is sent on submit (not per keystroke): half the name checker's limits.
const LOOKUP_LIMIT: Limit = {
  bucket: 'lookup',
  windows: [
    { seconds: 10, max: 10 },
    { seconds: 60, max: 30 },
    { seconds: 3600, max: 300 },
  ],
  error: 'Too many lookups. Wait a minute and try again.',
};

/**
 * POST /api/lookup { name, token }: the www Look up (www only). Origin, limits, Turnstile and errors: src/lib/api/www.ts.
 * `name` is normalised like the old /lookup page (a pasted address or URL finds its pod). Read-only.
 *   200 { name, pod: PublicPod }    the pod's public record
 *   200 { name, check: NameCheck }  nobody has it: what the checker says; `message` on every status but free
 *   400 { error }                   empty or longer than 100 characters (checked before Turnstile)
 */
const api = wwwApi<string>({
  action: 'lookup',
  limit: LOOKUP_LIMIT,
  prepare: (raw) => {
    if (raw.length > LOOKUP_MAX_INPUT) return { response: fail(400, `Enter at most ${LOOKUP_MAX_INPUT} characters.`) };
    const name = lookupName(raw);
    return name ? { value: name } : { response: fail(400, 'Enter a pod name to look up.') };
  },
  answer: async (deps, name) => ({ name, ...(await lookupPod(deps, name)) }),
});

export const POST = api.POST;
export const OPTIONS = api.OPTIONS;
export const GET = api.GET;
export const PUT = api.PUT;
export const PATCH = api.PATCH;
export const DELETE = api.DELETE;
