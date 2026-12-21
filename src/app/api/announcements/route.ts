import { publicGet } from '@/lib/api/public-get';
import { publicAnnouncement } from '@/lib/announcements/public';
import { readAnnouncements } from '@/lib/announcements/read';
import { pickAnnouncements } from '@/lib/announcements/rules';
import { clockOf } from '@/lib/cron/common';

export const dynamic = 'force-dynamic';

/** Thrown when the read failed or ran out of time, so the answer is the empty fallback and is not cached. */
class AnnouncementsUnavailable extends Error {
  override name = 'AnnouncementsUnavailable';
}

const NONE = { bar: null, popup: null };

/**
 * GET /api/announcements?site=www: the bar and the popup the static public site shows, picked for a visitor who is
 * not signed in (messages for everyone, shown on www or both). Fetched by www after the page has loaded; CORS and
 * caching: src/lib/api/public-get.ts. The read gives up after 1.5 s, so this never hangs.
 *   200 { bar, popup }        each null or { id, kind, tone, title, body, linkText, linkUrl, showOnce, version }
 *   200 { bar: null, popup: null } with no-store when the read fails: a failure never shows as an error on www
 *   400 { error }             site is missing or not "www"
 */
const api = publicGet({
  name: 'announcements',
  cache: 'public, max-age=60, s-maxage=60, stale-while-revalidate=300',
  fallback: { status: 200, body: NONE },
  refuse: (req) => {
    const site = new URL(req.url).searchParams.getAll('site');
    return site.length === 1 && site[0] === 'www' ? null : { status: 400, body: { error: 'Ask with ?site=www.' } };
  },
  answer: async (_req, deps) => {
    const now = clockOf(deps);
    const rows = await readAnnouncements();
    if (!rows) throw new AnnouncementsUnavailable();
    const { bar, popup } = pickAnnouncements(rows, { now, site: 'www', viewer: 'anon' });
    return { bar: bar && publicAnnouncement(bar), popup: popup && publicAnnouncement(popup) };
  },
});

export const GET = api.GET;
export const OPTIONS = api.OPTIONS;
export const POST = api.POST;
export const PUT = api.PUT;
export const PATCH = api.PATCH;
export const DELETE = api.DELETE;
