import type { PageAnnouncements } from '@/lib/announcements/page';
import { AnnouncementBar } from './announcement-bar';
import { AnnouncementPopup } from './announcement-popup';

/**
 * A page's bar and popup, drawn first in the body (right after the skip link). Each route group's layout (and the 404)
 * draws this once, for its viewer; the root layout draws none, so a page never gets two.
 */
export function Announcements({ picks }: { picks: PageAnnouncements }) {
  return (
    <>
      {picks.bar && <AnnouncementBar announcement={picks.bar} />}
      {picks.popup && <AnnouncementPopup key={picks.popup.storageKey} announcement={picks.popup.announcement} storageKey={picks.popup.storageKey} />}
    </>
  );
}
