import { cronRoute } from '@/lib/cron/auth';
import { runScan } from '@/lib/cron/scan';
import { getDeps } from '@/lib/deps';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function handler(req: Request) {
  return cronRoute(req, () => runScan(getDeps()));
}

export const GET = handler;
export const POST = handler;
