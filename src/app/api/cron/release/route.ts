import { cronRoute } from '@/lib/cron/auth';
import { runReserveCron } from '@/lib/cron/reserve';
import { getDeps } from '@/lib/deps';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Daily 04:00 UTC (cron-job.org): the 14-day pointing clock of reserved pods. 7-day and 1-day reminders, releases.
function handler(req: Request) {
  return cronRoute(req, () => runReserveCron(getDeps()));
}

export const GET = handler;
export const POST = handler;
