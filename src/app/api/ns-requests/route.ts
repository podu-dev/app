import { isAdminUser } from '@/lib/admin/guard';
import { getDeps } from '@/lib/deps';
import { isPrelaunch, NS_OPENS_TEXT } from '@/lib/launch';
import { createNsRequest, listMyNsRequests } from '@/lib/requests/ns';
import { csrfBlock, fail, failWith, guarded, json, nsRequestSchema, parseBody, sessionUser } from '@/lib/api/http';
import { limitByUser, USER_LISTS, USER_WRITES } from '@/lib/api/limit';

// Up to six DoH lookups (5 s timeout each, run in parallel) before the insert.
export const maxDuration = 30;

export function GET() {
  return guarded(async () => {
    const user = await sessionUser();
    if (!user) return fail(401, 'Sign in first.');
    const deps = getDeps();
    const limited = await limitByUser(deps, user.id, USER_LISTS);
    if (limited) return limited;
    return json({ requests: await listMyNsRequests(deps, user) }, 200, { 'Cache-Control': 'no-store' });
  });
}

export function POST(req: Request) {
  return guarded(async () => {
    const blocked = csrfBlock(req, { json: true });
    if (blocked) return blocked;
    const user = await sessionUser();
    if (!user) return fail(401, 'Sign in first.');
    // Early access: NS delegation opens on launch day; admins (the admins table) may test it before.
    if (isPrelaunch() && !(await isAdminUser(getDeps(), user))) return fail(503, NS_OPENS_TEXT);
    const deps = getDeps();
    const limited = await limitByUser(deps, user.id, USER_WRITES);
    if (limited) return limited;
    const parsed = await parseBody(req, nsRequestSchema);
    if ('response' in parsed) return parsed.response;
    const r = await createNsRequest(deps, user, parsed.data);
    if (!r.ok) return failWith(r);
    return json({ ok: true }, 201);
  });
}
