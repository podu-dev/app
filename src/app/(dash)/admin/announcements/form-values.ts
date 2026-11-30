import type { AnnouncementAudience, AnnouncementKind, AnnouncementTone, AnnouncementWhere } from '@/lib/announcements/rules';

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

export const utcInput = (d: Date | string | null): string => (d ? new Date(d).toISOString().slice(0, 16) : '');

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
    showOnce: a.kind === 'popup' ? a.showOnce : true,
  };
}

const asUtc = (v: string): string | null => (v.trim() ? `${v.trim()}Z` : null);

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

export const oneLine = (s: string): string => s.replace(/\r\n|[\r\n\u2028\u2029]/g, ' ');

export const charCount = (s: string): number => [...s].length;
