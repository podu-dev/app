import { isAdminUser } from '@/lib/admin/guard';
import { getDeps } from '@/lib/deps';
import { isPrelaunch, NAMES_OPEN_TEXT } from '@/lib/launch';
import { createNameRequest, listMyNameRequests } from '@/lib/requests/names';
import { issueChallenge } from '@/lib/security/challenge';
import { checkHuman } from '@/lib/security/human';
import { csrfBlock, fail, failWith, guarded, json, nameRequestSchema, parseBody, sessionUser } from '@/lib/api/http';
import { limitByUser, USER_LISTS, USER_WRITES } from '@/lib/api/limit';

export function GET() {
  return guarded(async () => {
    const user = await sessionUser();
    if (!user) return fail(401, 'Sign in first.');
    const deps = getDeps();
    const limited = await limitByUser(deps, user.id, USER_LISTS);
    if (limited) return limited;
    return json({ requests: await listMyNameRequests(deps, user) }, 200, { 'Cache-Control': 'no-store' });
  });
}

export function POST(req: Request) {
  return guarded(async () => {
    const blocked = csrfBlock(req, { json: true });
    if (blocked) return blocked;
    const user = await sessionUser();
    if (!user) return fail(401, 'Sign in first.');
    // Early access: name requests open on launch day; admins (the admins table) may test them before.
    if (isPrelaunch() && !(await isAdminUser(getDeps(), user))) return fail(503, NAMES_OPEN_TEXT);
    const deps = getDeps();
    const limited = await limitByUser(deps, user.id, USER_WRITES);
    if (limited) return limited;
    const parsed = await parseBody(req, nameRequestSchema);
    if ('response' in parsed) return parsed.response;
    const { recaptchaToken, recaptchaV2Token, challengeToken, ...input } = parsed.data;
    const human = await checkHuman(req, user.id, 'name_request', { v3: recaptchaToken, v2: recaptchaV2Token, challenge: challengeToken });
    if (human === 'challenge') {
      return json({ error: "Please confirm you're human.", challenge: 'v2', challengeToken: issueChallenge(user.id, 'name_request') }, 400);
    }
    if (human !== 'ok') return fail(400, "Please try again — we couldn't confirm you're human.");
    const r = await createNameRequest(deps, user, input);
    if (!r.ok) return failWith(r);
    return json({ ok: true }, 201);
  });
}
