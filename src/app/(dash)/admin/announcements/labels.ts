import type { BadgeTone } from '@/components/ui/badge';
import type { AnnouncementAudience, AnnouncementKind, AnnouncementState, AnnouncementTone, AnnouncementWhere } from '@/lib/announcements/rules';

/** The words Admin › Announcements uses for each stored value. */
export const KIND_LABEL: Record<AnnouncementKind, string> = { bar: 'Bar', popup: 'Popup' };
export const TONE_LABEL: Record<AnnouncementTone, string> = { info: 'Info', warning: 'Warning' };
/** Short words for the table. */
export const WHERE_LABEL: Record<AnnouncementWhere, string> = { dash: 'Dashboard', www: 'Website', both: 'Both' };
/** The form's choices name the website by its address. */
export const WHERE_CHOICE: Record<AnnouncementWhere, string> = { dash: 'Dashboard', www: 'Website (www)', both: 'Both' };
export const WHO_LABEL: Record<AnnouncementAudience, string> = { everyone: 'Everyone', signed_in: 'Signed-in users', admins: 'Admins only' };

export const STATE_CHIP: Record<AnnouncementState, { word: string; tone: BadgeTone }> = {
  showing: { word: 'Showing', tone: 'ok' },
  scheduled: { word: 'Scheduled', tone: 'info' },
  ended: { word: 'Ended', tone: 'neutral' },
  off: { word: 'Off', tone: 'outline' },
};
