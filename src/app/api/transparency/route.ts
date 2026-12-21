import { publicGet } from '@/lib/api/public-get';
import { clockOf } from '@/lib/cron/common';
import { transparencyCounts } from '@/lib/transparency/counts';

export const dynamic = 'force-dynamic';

/**
 * GET /api/transparency: pods taken down and released per month (UTC), by reason code. Counts only. Fetched by the
 * www transparency page; CORS, caching and errors: src/lib/api/public-get.ts.
 *   200 { months: MonthCounts, generatedAt }  cached at the edge for an hour
 *   503 { error }                             the database can't be read (not cached)
 */
const api = publicGet({
  name: 'transparency',
  cache: 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400',
  fallback: { status: 503, body: { error: 'Try again in a moment.' } },
  answer: async (_req, deps) => {
    const now = clockOf(deps);
    return { months: await transparencyCounts(deps.db, now), generatedAt: now.toISOString() };
  },
});

export const GET = api.GET;
export const OPTIONS = api.OPTIONS;
export const POST = api.POST;
export const PUT = api.PUT;
export const PATCH = api.PATCH;
export const DELETE = api.DELETE;
