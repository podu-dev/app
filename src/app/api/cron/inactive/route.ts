import { cronRoute } from '@/lib/cron/auth';
import { runInactive } from '@/lib/cron/inactive';
import { getDeps } from '@/lib/deps';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Daily 03:00 UTC (cron-job.org). Inactive warnings and releases, then retention pruning.
function handler(req: Request) {
  return cronRoute(req, () => runInactive(getDeps()));
}

export const GET = handler;
export const POST = handler;
