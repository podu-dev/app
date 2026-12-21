import { getDeps } from '@/lib/deps';
import { claimPod, podLimitFor } from '@/lib/pods/service';
import { listMyPods } from '@/lib/pods/queries';
import { checkHuman } from '@/lib/security/human';
import { issueChallenge } from '@/lib/security/challenge';
import { claimSchema, csrfBlock, fail, failWith, guarded, json, parseBody, sessionUser } from '@/lib/api/http';
import { limitByUser, USER_LISTS, USER_WRITES } from '@/lib/api/limit';

// DNS writes (list + several PUTs, 8 s timeout each) can outlast the default function limit.
export const maxDuration = 60;

export function GET() {
  return guarded(async () => {
    const user = await sessionUser();
    if (!user) return fail(401, 'Sign in first.');
    const deps = getDeps();
    const limited = await limitByUser(deps, user.id, USER_LISTS);
    if (limited) return limited;
    const [pods, limit] = await Promise.all([listMyPods(deps, user), podLimitFor(deps, user.id)]);
    return json({ pods, limit }, 200, { 'Cache-Control': 'no-store' });
  });
}

export function POST(req: Request) {
  return guarded(async () => {
    const blocked = csrfBlock(req, { json: true });
    if (blocked) return blocked;
    const user = await sessionUser();
    if (!user) return fail(401, 'Sign in first.');
    const deps = getDeps();
    const limited = await limitByUser(deps, user.id, USER_WRITES);
    if (limited) return limited;
    const parsed = await parseBody(req, claimSchema);
    if ('response' in parsed) return parsed.response;
    const { recaptchaToken, recaptchaV2Token, challengeToken, ...input } = parsed.data;
    const human = await checkHuman(req, user.id, 'claim', { v3: recaptchaToken, v2: recaptchaV2Token, challenge: challengeToken });
    if (human === 'challenge') {
      return json({ error: "Please confirm you're human.", challenge: 'v2', challengeToken: issueChallenge(user.id, 'claim') }, 400);
    }
    if (human !== 'ok') return fail(400, "Please try again — we couldn't confirm you're human.");
    const r = await claimPod(deps, user, input);
    if (!r.ok) return failWith(r);
    // Reserved at once, no DNS: 201 with the end of the pointing clock.
    return json({ status: r.status, pod: r.pod }, 201);
  });
}
