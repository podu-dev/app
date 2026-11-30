import { lookupPod } from '@/lib/pods/lookup';
import { fail } from '@/lib/api/http';
import type { Limit } from '@/lib/api/limit';
import { wwwApi } from '@/lib/api/www';
import { LOOKUP_MAX_INPUT, lookupName } from '@/content/site/lookup/lookup-name';

export const dynamic = 'force-dynamic';

const LOOKUP_LIMIT: Limit = {
  bucket: 'lookup',
  windows: [
    { seconds: 10, max: 10 },
    { seconds: 60, max: 30 },
    { seconds: 3600, max: 300 },
  ],
  error: 'Too many lookups. Wait a minute and try again.',
};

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
