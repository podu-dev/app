import { guarded, json } from '@/lib/api/http';
import { cronAuthorized, NO_STORE } from '@/lib/cron/auth';
import { runTick } from '@/lib/cron/tick';
import { getDeps } from '@/lib/deps';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function handler(req: Request) {
  return guarded(async () => {
    const auth = cronAuthorized(req);
    if (!auth.ok) return auth.response;
    const r = await runTick(getDeps(), { url: new URL(req.url) });
    return json(r.body, r.status, NO_STORE);
  });
}

export const GET = handler;
export const POST = handler;
