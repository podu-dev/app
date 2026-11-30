import { z } from 'zod';
import { signOut } from '@/auth';
import { deleteUserAccount } from '@/lib/account/delete';
import { csrfBlock, fail, guarded, json, parseBody, sessionUser } from '@/lib/api/http';
import { limitByIp, limitByUser, type Limit } from '@/lib/api/limit';
import { getDeps } from '@/lib/deps';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({ confirm: z.string().max(255) });
const DELETE_LIMIT: Limit = {
  bucket: 'account-delete',
  windows: [
    { seconds: 60, max: 5 },
    { seconds: 3600, max: 10 },
  ],
  error: 'Too many attempts. Wait a while and try again.',
};
const NO_STORE = { 'Cache-Control': 'no-store' };

export function POST(req: Request) {
  return guarded(async () => {
    const blocked = csrfBlock(req, { json: true });
    if (blocked) return blocked;
    const user = await sessionUser();
    if (!user) return fail(401, 'Sign in first.');
    const deps = getDeps();
    const limited = (await limitByIp(deps, req, DELETE_LIMIT)) ?? (await limitByUser(deps, user.id, DELETE_LIMIT));
    if (limited) return limited;
    const parsed = await parseBody(req, bodySchema);
    if ('response' in parsed) return parsed.response;
    const r = await deleteUserAccount(deps, user.id, { by: 'self', confirm: parsed.data.confirm });
    if (!r.ok) return fail(r.status, r.error);
    await signOut({ redirect: false });
    return json({ ok: true }, 200, NO_STORE);
  });
}
