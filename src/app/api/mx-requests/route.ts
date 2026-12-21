import { isAdminUser } from '@/lib/admin/guard';
import { getDeps } from '@/lib/deps';
import { isPrelaunch, MX_OPENS_TEXT } from '@/lib/launch';
import { createMxRequest, listMyMxRequests } from '@/lib/requests/mx';
import { csrfBlock, fail, failWith, guarded, json, mxRequestSchema, parseBody, sessionUser } from '@/lib/api/http';
import { limitByUser, USER_LISTS, USER_WRITES } from '@/lib/api/limit';

export function GET() {
  return guarded(async () => {
    const user = await sessionUser();
    if (!user) return fail(401, 'Sign in first.');
    const deps = getDeps();
    const limited = await limitByUser(deps, user.id, USER_LISTS);
    if (limited) return limited;
    return json({ requests: await listMyMxRequests(deps, user) }, 200, { 'Cache-Control': 'no-store' });
  });
}

/** Ask for email (MX) records on one of your pods; an admin approves or refuses by hand. */
export function POST(req: Request) {
  return guarded(async () => {
    const blocked = csrfBlock(req, { json: true });
    if (blocked) return blocked;
    const user = await sessionUser();
    if (!user) return fail(401, 'Sign in first.');
    // Early access: email requests open on launch day; admins (the admins table) may test them before.
    if (isPrelaunch() && !(await isAdminUser(getDeps(), user))) return fail(503, MX_OPENS_TEXT);
    const deps = getDeps();
    const limited = await limitByUser(deps, user.id, USER_WRITES);
    if (limited) return limited;
    const parsed = await parseBody(req, mxRequestSchema);
    if ('response' in parsed) return parsed.response;
    const r = await createMxRequest(deps, user, parsed.data);
    if (!r.ok) return failWith(r);
    return json({ ok: true }, 201);
  });
}
