import { getDeps } from '@/lib/deps';
import { csrfBlock, fail, guarded, json, sessionUser } from '@/lib/api/http';
import { limitByUser, limitByUserScope, type Limit } from '@/lib/api/limit';
import { liveCheck } from '@/lib/pods/live-check';
import { normName, ownedPod } from '@/lib/pods/service';

export const maxDuration = 30;
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ name: string }> };

const POD_NAME = /^[a-z0-9-]{1,63}$/;
const NOT_FOUND = 'Pod not found.';

const USER_LIMIT: Limit = { bucket: 'pod-check', windows: [{ seconds: 3600, max: 30 }], error: 'Too many checks. Try again later.' };
const POD_LIMIT: Limit = {
  bucket: 'pod-check-pod',
  windows: [{ seconds: 3600, max: 6 }],
  error: "You've checked this pod 6 times this hour. Try again later.",
};

export function POST(req: Request, ctx: Ctx) {
  return guarded(async () => {
    const blocked = csrfBlock(req, { json: false });
    if (blocked) return blocked;
    const user = await sessionUser();
    if (!user) return fail(401, 'Sign in first.');
    const deps = getDeps();
    const limited = await limitByUser(deps, user.id, USER_LIMIT);
    if (limited) return limited;
    const name = normName((await ctx.params).name);
    if (!POD_NAME.test(name)) return fail(404, NOT_FOUND);
    const pod = await ownedPod(deps, user, name);
    if (!pod) return fail(404, NOT_FOUND);
    if (pod.status === 'reserved') return fail(409, 'Point the pod first, then check it.');
    if (pod.status === 'suspended') return fail(409, 'This pod was taken down.');
    if (pod.status === 'deleting') return fail(409, 'This pod is being released.');
    const podLimited = await limitByUserScope(deps, user.id, `pod:${name}`, POD_LIMIT);
    if (podLimited) return podLimited;
    const result = await liveCheck(pod, { now: deps.now });
    return json(result, 200, { 'Cache-Control': 'no-store' });
  });
}
