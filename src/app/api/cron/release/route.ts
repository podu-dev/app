import { cronRoute } from '@/lib/cron/auth';
import { runReserveCron } from '@/lib/cron/reserve';
import { getDeps } from '@/lib/deps';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function handler(req: Request) {
  return cronRoute(req, () => runReserveCron(getDeps()));
}

export const GET = handler;
export const POST = handler;
