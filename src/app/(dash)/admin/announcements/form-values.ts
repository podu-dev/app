import type { AnnouncementAudience, AnnouncementKind, AnnouncementTone, AnnouncementWhere } from '@/lib/announcements/rules';

/** What the admin form holds while it is edited. Dates are `datetime-local` values read as UTC ('' for none). */
export type FormValues = {
  kind: AnnouncementKind;
  tone: AnnouncementTone;
  title: string;
  body: string;
  linkText: string;
  linkUrl: string;
  where: AnnouncementWhere;
  audience: AnnouncementAudience;
  enabled: boolean;
  startsAt: string;
  endsAt: string;
  showOnce: boolean;
};

/** A new message: an info bar on the dashboard for everyone, switched off until it is ready. */
export const EMPTY_FORM: FormValues = {
  kind: 'bar',
  tone: 'info',
  title: '',
  body: '',
  linkText: '',
  linkUrl: '',
  where: 'dash',
  audience: 'everyone',
  enabled: false,
  startsAt: '',
  endsAt: '',
  showOnce: true,
};

/** A stored time as a `datetime-local` value in UTC ("2027-03-05T08:00"), or '' for none. */
export const utcInput = (d: Date | string | null): string => (d ? new Date(d).toISOString().slice(0, 16) : '');

/** The saved message's values, for the edit form. Dates arrive as ISO strings from the server page. */
export function formValuesOf(a: {
  kind: AnnouncementKind;
  tone: AnnouncementTone;
  title: string;
  body: string;
  linkText: string | null;
  linkUrl: string | null;
  where: AnnouncementWhere;
  audience: AnnouncementAudience;
  enabled: boolean;
  startsAt: Date | string | null;
  endsAt: Date | string | null;
  showOnce: boolean;
}): FormValues {
  return {
    kind: a.kind,
    tone: a.tone,
    title: a.title,
    body: a.body,
    linkText: a.linkText ?? '',
    linkUrl: a.linkUrl ?? '',
    where: a.where,
    audience: a.audience,
    enabled: a.enabled,
    startsAt: utcInput(a.startsAt),
    endsAt: utcInput(a.endsAt),
    // A bar is stored with show once off; switching it to a popup starts from the usual choice.
    showOnce: a.kind === 'popup' ? a.showOnce : true,
  };
}

/** A `datetime-local` value sent as UTC: "2027-03-05T08:00" → "2027-03-05T08:00Z"; '' → null. */
const asUtc = (v: string): string | null => (v.trim() ? `${v.trim()}Z` : null);

/** The JSON the admin API takes. Show once is sent as false for a bar (the server stores it so anyway). */
export function payloadOf(v: FormValues) {
  return {
    kind: v.kind,
    tone: v.tone,
    title: v.title,
    body: v.body,
    linkText: v.linkText,
    linkUrl: v.linkUrl,
    where: v.where,
    audience: v.audience,
    enabled: v.enabled,
    startsAt: asUtc(v.startsAt),
    endsAt: asUtc(v.endsAt),
    showOnce: v.kind === 'popup' ? v.showOnce : false,
  };
}

/** Newlines (and the Unicode line separators) become one space: the text is one paragraph. */
export const oneLine = (s: string): string => s.replace(/\r\n|[\r\n\u2028\u2029]/g, ' ');

/** Length in characters as the server counts them (code points). */
export const charCount = (s: string): number => [...s].length;
