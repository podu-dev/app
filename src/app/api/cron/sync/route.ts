import { cronRoute } from '@/lib/cron/auth';
import { clockOf } from '@/lib/cron/common';
import { driftDue, runSync } from '@/lib/cron/sync';
import { dnsProvider, getDeps } from '@/lib/deps';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function handler(req: Request) {
  return cronRoute(req, async (url) => {
    const deps = { ...getDeps(), dns: dnsProvider() };
    return runSync(deps, { drift: driftDue(url, clockOf(deps)) });
  });
}

export const GET = handler;
export const POST = handler;
