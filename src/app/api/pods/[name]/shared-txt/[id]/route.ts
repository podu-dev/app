import { getDeps } from '@/lib/deps';
import { removeSharedTxt } from '@/lib/pods/shared-txt';
import { csrfBlock, fail, failWith, guarded, json, sessionUser } from '@/lib/api/http';
import { limitByUser, USER_WRITES } from '@/lib/api/limit';

// The whole shared set is listed and rewritten (8 s timeout per DNS call).
export const maxDuration = 60;

type Ctx = { params: Promise<{ name: string; id: string }> };

const ID_RE = /^[1-9][0-9]{0,15}$/;

/** Removes one of this pod's shared verification values. 200 when DNS is updated, 202 when the sync finishes it. */
export function DELETE(req: Request, ctx: Ctx) {
  return guarded(async () => {
    const blocked = csrfBlock(req, { json: false });
    if (blocked) return blocked;
    const user = await sessionUser();
    if (!user) return fail(401, 'Sign in first.');
    const deps = getDeps();
    const limited = await limitByUser(deps, user.id, USER_WRITES);
    if (limited) return limited;
    const { name, id } = await ctx.params;
    if (!ID_RE.test(id) || !Number.isSafeInteger(Number(id))) return fail(404, 'That verification value was not found.');
    const r = await removeSharedTxt(deps, user, name, Number(id));
    if (!r.ok) return failWith(r);
    return r.status === 'removed' ? json({ ok: true }) : json({ ok: true, status: 'pending' }, 202);
  });
}
