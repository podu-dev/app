import { publicAnnouncement, type PublicAnnouncement } from './public';
import { activeAnnouncements } from './read';
import { pickAnnouncements, seenKey, type Viewer } from './rules';

/** What a dashboard page draws: at most one bar and one popup; the popup with its show-once storage key. */
export type PageAnnouncements = {
  bar: PublicAnnouncement | null;
  popup: { announcement: PublicAnnouncement; storageKey: string } | null;
};

/**
 * The bar and popup for a dashboard page and this viewer. Never throws and never waits longer than the read's time
 * limit: a failed or slow read shows nothing.
 */
export async function pageAnnouncements(viewer: Viewer, now: Date = new Date()): Promise<PageAnnouncements> {
  const { bar, popup } = pickAnnouncements(await activeAnnouncements(), { now, site: 'dash', viewer });
  return {
    bar: bar && publicAnnouncement(bar),
    popup: popup && { announcement: publicAnnouncement(popup), storageKey: seenKey(popup) },
  };
}
