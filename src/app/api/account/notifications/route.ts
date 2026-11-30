import { z } from 'zod';
import { setNotifyHealth } from '@/lib/account/profile';
import { csrfBlock, fail, guarded, json, parseBody, sessionUser } from '@/lib/api/http';
import { limitByUser, type Limit } from '@/lib/api/limit';
import { getDeps } from '@/lib/deps';

export const dynamic = 'force-dynamic';

const bodySchema = z.strictObject({ notifyHealth: z.boolean() });
const NOTIFY_LIMIT: Limit = {
  bucket: 'account-notify',
  windows: [
    { seconds: 60, max: 10 },
    { seconds: 3600, max: 40 },
  ],
  error: 'Too many changes. Wait a minute and try again.',
};
const NO_STORE = { 'Cache-Control': 'no-store' };

export function PATCH(req: Request) {
  return guarded(async () => {
    const blocked = csrfBlock(req, { json: true });
    if (blocked) return blocked;
    const user = await sessionUser();
    if (!user) return fail(401, 'Sign in first.');
    const deps = getDeps();
    const limited = await limitByUser(deps, user.id, NOTIFY_LIMIT);
    if (limited) return limited;
    const parsed = await parseBody(req, bodySchema);
    if ('response' in parsed) return parsed.response;
    const r = await setNotifyHealth(deps, user, parsed.data.notifyHealth);
    if (!r.ok) return fail(r.status, r.error);
    return json({ ok: true, notifyHealth: r.notifyHealth }, 200, NO_STORE);
  });
}
