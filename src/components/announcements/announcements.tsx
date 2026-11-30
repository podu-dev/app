import type { PageAnnouncements } from '@/lib/announcements/page';
import { AnnouncementBar } from './announcement-bar';
import { AnnouncementPopup } from './announcement-popup';

export function Announcements({ picks }: { picks: PageAnnouncements }) {
  return (
    <>
      {picks.bar && <AnnouncementBar announcement={picks.bar} />}
      {picks.popup && <AnnouncementPopup key={picks.popup.storageKey} announcement={picks.popup.announcement} storageKey={picks.popup.storageKey} />}
    </>
  );
}
