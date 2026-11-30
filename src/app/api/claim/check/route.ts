import { z } from 'zod';
import { getDeps } from '@/lib/deps';
import { checkName } from '@/lib/pods/service';
import { csrfBlock, fail, guarded, json, parseBody, sessionUser } from '@/lib/api/http';
import { limitByUser, type Limit } from '@/lib/api/limit';

export const dynamic = 'force-dynamic';

const CLAIM_CHECK_LIMIT: Limit = {
  bucket: 'claim-check',
  windows: [
    { seconds: 60, max: 60 },
    { seconds: 3600, max: 600 },
  ],
  error: 'Too many checks. Wait a minute and try again.',
};
const checkSchema = z.strictObject({ name: z.string().max(100) });

export function POST(req: Request) {
  return guarded(async () => {
    const blocked = csrfBlock(req, { json: true });
    if (blocked) return blocked;
    const user = await sessionUser();
    if (!user) return fail(401, 'Sign in first.');
    const deps = getDeps();
    const limited = await limitByUser(deps, user.id, CLAIM_CHECK_LIMIT);
    if (limited) return limited;
    const parsed = await parseBody(req, checkSchema);
    if ('response' in parsed) return parsed.response;
    return json(await checkName(deps, parsed.data.name), 200, { 'Cache-Control': 'no-store' });
  });
}
