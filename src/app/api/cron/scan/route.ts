import { cronRoute } from '@/lib/cron/auth';
import { runScan } from '@/lib/cron/scan';
import { getDeps } from '@/lib/deps';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Every 30 minutes (cron-job.org).
function handler(req: Request) {
  return cronRoute(req, () => runScan(getDeps()));
}

export const GET = handler;
export const POST = handler;
