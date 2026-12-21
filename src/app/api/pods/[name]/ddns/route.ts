import { getDeps } from '@/lib/deps';
import { createDdnsToken, deleteDdnsToken } from '@/lib/pods/ddns';
import { issueChallenge } from '@/lib/security/challenge';
import { checkHuman } from '@/lib/security/human';
import { csrfBlock, ddnsTokenSchema, fail, failWith, guarded, json, parseBody, sessionUser } from '@/lib/api/http';
import { limitByUser, USER_WRITES } from '@/lib/api/limit';

type Ctx = { params: Promise<{ name: string }> };
const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * Turn on automatic IP updates, or regenerate the token (the old one stops working at once). Owner only, same origin,
 * reCAPTCHA v3 with the v2 fallback. Answers {token} once with no-store; only its hash is kept. Another user's pod and
 * no such pod both answer 404.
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
    const parsed = await parseBody(req, ddnsTokenSchema);
    if ('response' in parsed) return parsed.response;
    const { recaptchaToken, recaptchaV2Token, challengeToken } = parsed.data;
    const human = await checkHuman(req, user.id, 'ddns_token', { v3: recaptchaToken, v2: recaptchaV2Token, challenge: challengeToken });
    if (human === 'challenge') {
      return json({ error: "Please confirm you're human.", challenge: 'v2', challengeToken: issueChallenge(user.id, 'ddns_token') }, 400);
    }
    if (human !== 'ok') return fail(400, "Please try again. We couldn't confirm you're human.");
    const r = await createDdnsToken(deps, user, (await ctx.params).name);
    if (!r.ok) return failWith(r);
    return json({ token: r.token }, 201, NO_STORE);
  });
}

/** Turn off automatic IP updates: the token is deleted. Owner only, same origin. */
export function DELETE(req: Request, ctx: Ctx) {
  return guarded(async () => {
    const blocked = csrfBlock(req, { json: false });
    if (blocked) return blocked;
    const user = await sessionUser();
    if (!user) return fail(401, 'Sign in first.');
    const deps = getDeps();
    const limited = await limitByUser(deps, user.id, USER_WRITES);
    if (limited) return limited;
    const r = await deleteDdnsToken(deps, user, (await ctx.params).name);
    if (!r.ok) return failWith(r);
    return json({ ok: true });
  });
}
