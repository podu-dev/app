import { getDeps } from '@/lib/deps';
import { guarded, json } from '@/lib/api/http';
import { databaseUp } from '@/lib/health';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' };

export async function GET() {
  const res = await guarded(async () => {
    const ok = await databaseUp(() => getDeps().db);
    return json({ ok }, ok ? 200 : 503, NO_STORE);
  });
  return res.status === 500 ? json({ ok: false }, 503, NO_STORE) : res;
}
