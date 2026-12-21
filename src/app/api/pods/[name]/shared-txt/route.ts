import { getDeps } from '@/lib/deps';
import { addSharedTxt } from '@/lib/pods/shared-txt';
import { csrfBlock, fail, failWith, guarded, json, parseBody, sessionUser, sharedTxtSchema } from '@/lib/api/http';
import { limitByUser, USER_WRITES } from '@/lib/api/limit';

// The whole shared set is listed and rewritten (8 s timeout per DNS call).
export const maxDuration = 60;

type Ctx = { params: Promise<{ name: string }> };

/**
 * Adds a host's verification value for this pod to the shared set (`_vercel.podu.dev`). Body: { preset: 'vercel',
 * value }. 201 when it is in DNS, 202 when the database has it and DNS follows from the sync.
 */
export function POST(req: Request, ctx: Ctx) {
  return guarded(async () => {
    const blocked = csrfBlock(req, { json: true });
    if (blocked) return blocked;
    const user = await sessionUser();
    if (!user) return fail(401, 'Sign in first.');
    const deps = getDeps();
    const limited = await limitByUser(deps, user.id, USER_WRITES);
    if (limited) return limited;
    const parsed = await parseBody(req, sharedTxtSchema);
    if ('response' in parsed) return parsed.response;
    const { name } = await ctx.params;
    const r = await addSharedTxt(deps, user, name, parsed.data.preset, parsed.data.value);
    if (!r.ok) return failWith(r);
    if (r.status === 'active') return json({ status: 'active', value: r.value }, 201);
    return json({ status: 'pending', value: r.value, message: 'Saved. It will appear in DNS shortly.' }, 202);
  });
}
