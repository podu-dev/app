import { getDeps } from '@/lib/deps';
import { guarded, json } from '@/lib/api/http';
import { databaseUp } from '@/lib/health';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * GET /api/health, for an uptime monitor: 200 { ok: true } when the database answers, else 503 { ok: false }. No auth,
 * no details, never cached. No per-IP limiter (that would itself write to the database): src/lib/health.ts pings at
 * most once per 10 seconds per instance instead.
 */
export async function GET() {
  const res = await guarded(async () => {
    const ok = await databaseUp(() => getDeps().db);
    return json({ ok }, ok ? 200 : 503, NO_STORE);
  });
  // Anything unexpected reads as down, without guarded's message.
  return res.status === 500 ? json({ ok: false }, 503, NO_STORE) : res;
}
