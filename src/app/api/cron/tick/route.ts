import { guarded, json } from '@/lib/api/http';
import { cronAuthorized, NO_STORE } from '@/lib/cron/auth';
import { runTick } from '@/lib/cron/tick';
import { getDeps } from '@/lib/deps';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Called every 5 minutes; runs whichever of sync, backup, inactive, release and scan are due (src/lib/cron/tick.ts).
// Each job records its own run; the call itself is not recorded. Nothing touches the database before auth.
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
