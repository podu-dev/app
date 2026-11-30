import { getDeps } from '@/lib/deps';
import { addSharedTxt } from '@/lib/pods/shared-txt';
import { csrfBlock, fail, failWith, guarded, json, parseBody, sessionUser, sharedTxtSchema } from '@/lib/api/http';
import { limitByUser, USER_WRITES } from '@/lib/api/limit';

export const maxDuration = 60;

type Ctx = { params: Promise<{ name: string }> };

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
