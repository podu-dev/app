import { getDeps } from '@/lib/deps';
import { githubLogin } from '@/lib/account/sign-ins';
import { toMyPod } from '@/lib/pods/queries';
import { deletePod, normName, ownedPod, updatePod } from '@/lib/pods/service';
import { sharedTxtByPod } from '@/lib/pods/shared-sync';
import { csrfBlock, fail, failWith, guarded, json, parseBody, sessionUser, updateSchema } from '@/lib/api/http';
import { LIMIT_WAIT_MESSAGE, limitByUser, USER_WRITES, type Limit } from '@/lib/api/limit';

export const maxDuration = 60;

type Ctx = { params: Promise<{ name: string }> };

const READ_LIMIT: Limit = {
  bucket: 'pod-read',
  windows: [
    { seconds: 60, max: 30 },
    { seconds: 3600, max: 300 },
  ],
  error: LIMIT_WAIT_MESSAGE,
};

const NOT_FOUND = 'No pod with that name.';
const NO_STORE = { 'Cache-Control': 'no-store' };

export function GET(_req: Request, ctx: Ctx) {
  return guarded(async () => {
    const user = await sessionUser();
    if (!user) return json({ error: 'Sign in first.' }, 401, NO_STORE);
    const deps = getDeps();
    const limited = await limitByUser(deps, user.id, READ_LIMIT);
    if (limited) return limited;
    const row = await ownedPod(deps, user, normName((await ctx.params).name));
    if (!row) return json({ error: NOT_FOUND }, 404, NO_STORE);
    const now = (deps.now ?? (() => new Date()))();
    const [shared, ghLogin] = await Promise.all([sharedTxtByPod(deps.db, [row.id], now), githubLogin(deps.db, user.id, user.login)]);
    return json({ pod: toMyPod(row, ghLogin, shared.get(row.id) ?? [], now) }, 200, NO_STORE);
  });
}

export function PATCH(req: Request, ctx: Ctx) {
  return guarded(async () => {
    const blocked = csrfBlock(req, { json: true });
    if (blocked) return blocked;
    const user = await sessionUser();
    if (!user) return fail(401, 'Sign in first.');
    const deps = getDeps();
    const limited = await limitByUser(deps, user.id, USER_WRITES);
    if (limited) return limited;
    const parsed = await parseBody(req, updateSchema);
    if ('response' in parsed) return parsed.response;
    const { name } = await ctx.params;
    const r = await updatePod(deps, user, name, parsed.data);
    if (!r.ok) return failWith(r);
    return json({ status: r.status }, r.status === 'pending' ? 202 : 200);
  });
}

export function DELETE(req: Request, ctx: Ctx) {
  return guarded(async () => {
    const blocked = csrfBlock(req, { json: false });
    if (blocked) return blocked;
    const user = await sessionUser();
    if (!user) return fail(401, 'Sign in first.');
    const deps = getDeps();
    const limited = await limitByUser(deps, user.id, USER_WRITES);
    if (limited) return limited;
    const { name } = await ctx.params;
    const r = await deletePod(deps, user, name);
    if (!r.ok) return failWith(r);
    return r.status === 'deleting' ? json({ ok: true, status: 'deleting' }, 202) : json({ ok: true });
  });
}
