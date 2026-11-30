import { publicGet } from '@/lib/api/public-get';
import { publicAnnouncement } from '@/lib/announcements/public';
import { readAnnouncements } from '@/lib/announcements/read';
import { pickAnnouncements } from '@/lib/announcements/rules';
import { clockOf } from '@/lib/cron/common';

export const dynamic = 'force-dynamic';

class AnnouncementsUnavailable extends Error {
  override name = 'AnnouncementsUnavailable';
}

const NONE = { bar: null, popup: null };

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
