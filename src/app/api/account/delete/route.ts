import { z } from 'zod';
import { signOut } from '@/auth';
import { deleteUserAccount } from '@/lib/account/delete';
import { csrfBlock, fail, guarded, json, parseBody, sessionUser } from '@/lib/api/http';
import { limitByIp, limitByUser, type Limit } from '@/lib/api/limit';
import { getDeps } from '@/lib/deps';

export const dynamic = 'force-dynamic';

// Loose bound only: deleteUserAccount compares the value with the stored username (GitHub allows 39 characters,
// GitLab 255).
const bodySchema = z.object({ confirm: z.string().max(255) });
// A person deletes an account once; a few typos are fine, a script guessing is not.
const DELETE_LIMIT: Limit = {
  bucket: 'account-delete',
  windows: [
    { seconds: 60, max: 5 },
    { seconds: 3600, max: 10 },
  ],
  error: 'Too many attempts. Wait a while and try again.',
};
const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * POST /api/account/delete { confirm: <username> }: the signed-in user deletes their own account.
 * Same-origin JSON only. Everything is checked again in one transaction (no pods in any status, not banned,
 * the username matches); on success the session cookies are cleared and the client goes to the public home.
 *   200 { ok: true }   deleted and signed out
 *   400 { error }      bad body or the username doesn't match
 *   401 / 403 { error }  not signed in / CSRF or a banned account
 *   409 { error }      pods remain
 *   429 { error }      too many attempts from this address or by this user (Retry-After)
 */
export function POST(req: Request) {
  return guarded(async () => {
    const blocked = csrfBlock(req, { json: true });
    if (blocked) return blocked;
    const user = await sessionUser();
    if (!user) return fail(401, 'Sign in first.');
    const deps = getDeps();
    // Per address and per user (same windows): a script can't spread guesses over addresses or accounts.
    const limited = (await limitByIp(deps, req, DELETE_LIMIT)) ?? (await limitByUser(deps, user.id, DELETE_LIMIT));
    if (limited) return limited;
    const parsed = await parseBody(req, bodySchema);
    if ('response' in parsed) return parsed.response;
    const r = await deleteUserAccount(deps, user.id, { by: 'self', confirm: parsed.data.confirm });
    if (!r.ok) return fail(r.status, r.error);
    // JWT sessions: signing out expires the session cookie on this response. The account row is gone already.
    await signOut({ redirect: false });
    return json({ ok: true }, 200, NO_STORE);
  });
}
