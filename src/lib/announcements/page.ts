import { publicAnnouncement, type PublicAnnouncement } from './public';
import { activeAnnouncements } from './read';
import { pickAnnouncements, seenKey, type Viewer } from './rules';

export type PageAnnouncements = {
  bar: PublicAnnouncement | null;
  popup: { announcement: PublicAnnouncement; storageKey: string } | null;
};

export async function pageAnnouncements(viewer: Viewer, now: Date = new Date()): Promise<PageAnnouncements> {
  const { bar, popup } = pickAnnouncements(await activeAnnouncements(), { now, site: 'dash', viewer });
  return {
    bar: bar && publicAnnouncement(bar),
    popup: popup && { announcement: publicAnnouncement(popup), storageKey: seenKey(popup) },
  };
}
