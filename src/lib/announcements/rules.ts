import { z } from 'zod';

/**
 * Announcements: which bar and popup a page shows, their states, and the admin form's rules. Pure, no database.
 * Text is plain and always rendered as text, so angle brackets and ampersands are allowed; what is refused are
 * characters that would break the one-line layout (newlines, control characters, line separators).
 */

/** The cache tag of the pages' announcements read; every admin change refreshes it. */
export const ANNOUNCEMENTS_TAG = 'announcements';

export const KINDS = ['bar', 'popup'] as const;
export const TONES = ['info', 'warning'] as const;
export const WHERES = ['dash', 'www', 'both'] as const;
export const AUDIENCES = ['everyone', 'signed_in', 'admins'] as const;

export type AnnouncementKind = (typeof KINDS)[number];
export type AnnouncementTone = (typeof TONES)[number];
export type AnnouncementWhere = (typeof WHERES)[number];
export type AnnouncementAudience = (typeof AUDIENCES)[number];

export type Announcement = {
  id: number;
  kind: AnnouncementKind;
  tone: AnnouncementTone;
  title: string;
  body: string;
  linkText: string | null;
  linkUrl: string | null;
  where: AnnouncementWhere;
  audience: AnnouncementAudience;
  enabled: boolean;
  startsAt: Date | null;
  endsAt: Date | null;
  showOnce: boolean;
  createdAt: Date;
  updatedAt: Date;
};

export type Viewer = 'anon' | 'user' | 'admin';
export type Site = 'dash' | 'www';
export type AnnouncementState = 'showing' | 'scheduled' | 'ended' | 'off';

/** Lengths in characters (Unicode code points, as Postgres char_length counts them). The table's checks match. */
export const TITLE_MAX = 80;
export const BODY_MAX = 300;
export const LINK_TEXT_MAX = 60;
export const LINK_URL_MAX = 500;

/** Off when switched off; otherwise by the dates: the start is inclusive, the end exclusive. */
export function announcementState(a: Pick<Announcement, 'enabled' | 'startsAt' | 'endsAt'>, now: Date): AnnouncementState {
  if (!a.enabled) return 'off';
  const t = now.getTime();
  if (a.endsAt && t >= a.endsAt.getTime()) return 'ended';
  if (a.startsAt && t < a.startsAt.getTime()) return 'scheduled';
  return 'showing';
}

/** Who may see each audience: everyone sees 'everyone', signed-in users also 'signed_in', admins everything. */
const SEES: Record<Viewer, readonly AnnouncementAudience[]> = {
  anon: ['everyone'],
  user: ['everyone', 'signed_in'],
  admin: ['everyone', 'signed_in', 'admins'],
};

function visible(a: Announcement, site: Site, viewer: Viewer): boolean {
  // www is public and static: it only ever gets messages for everyone, whatever the caller says about the viewer.
  if (site === 'www') return a.audience === 'everyone' && (a.where === 'www' || a.where === 'both');
  return (a.where === 'dash' || a.where === 'both') && SEES[viewer].includes(a.audience);
}

const newer = (a: Announcement, b: Announcement) => a.createdAt.getTime() - b.createdAt.getTime() || a.id - b.id;

/** The one bar and the one popup to show: of the rows showing now for this site and viewer, the newest of each kind. */
export function pickAnnouncements(rows: readonly Announcement[], ctx: { now: Date; site: Site; viewer: Viewer }): { bar: Announcement | null; popup: Announcement | null } {
  let bar: Announcement | null = null;
  let popup: Announcement | null = null;
  for (const a of rows) {
    if (announcementState(a, ctx.now) !== 'showing' || !visible(a, ctx.site, ctx.viewer)) continue;
    if (a.kind === 'bar') bar = !bar || newer(a, bar) > 0 ? a : bar;
    else popup = !popup || newer(a, popup) > 0 ? a : popup;
  }
  return { bar, popup };
}

/** The browser storage key for a closed show-once popup. An edit changes updatedAt, so the popup shows once more. */
export const seenKey = (a: Pick<Announcement, 'id' | 'updatedAt'>): string => `podu-announcement-${a.id}-${a.updatedAt.getTime()}`;

// ---------------------------------------------------------------------------------------------------------------------
// The admin form

export const MESSAGES = {
  kind: 'Choose a bar or a popup.',
  tone: 'Choose info or warning.',
  where: 'Choose where it shows.',
  audience: 'Choose who sees it.',
  title: `Write a title of 1 to ${TITLE_MAX} characters.`,
  titleLine: 'Keep the title to one line of plain text.',
  body: `Keep the text to ${BODY_MAX} characters or fewer.`,
  bodyLine: 'Keep the text to one paragraph of plain text.',
  linkText: `Keep the link text to ${LINK_TEXT_MAX} characters or fewer.`,
  linkTextLine: 'Keep the link text to one line of plain text.',
  linkUrl: 'Use a full address that starts with https://.',
  linkTextMissing: 'Add the link text, or remove the address.',
  linkUrlMissing: 'Add the link address, or remove the link text.',
  startsAt: 'Pick a real start date and time.',
  endsAt: 'Pick a real end date and time.',
  order: 'The end must be after the start.',
  onOff: 'Choose on or off.',
  showOnce: 'Choose whether it shows once.',
} as const;

/** Control characters (C0, DEL, C1) and the Unicode line and paragraph separators. */
const NOT_ONE_LINE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
const chars = (s: string) => [...s].length;

/** A trimmed one-line string of min..max characters; missing or null reads as ''. */
const oneLine = (min: number, max: number, lengthMsg: string, lineMsg: string) =>
  z
    .string({ error: lengthMsg })
    .nullish()
    .transform((v) => (v ?? '').trim())
    .pipe(
      z
        .string()
        .refine((s) => chars(s) >= min && chars(s) <= max, { error: lengthMsg, abort: true })
        .refine((s) => !NOT_ONE_LINE.test(s), { error: lineMsg }),
    );

/** Optional text: blank or missing reads as null. */
const blankToNull = (v: unknown) => (typeof v === 'string' && v.trim() === '' ? null : v);

const linkUrl = z.preprocess(
  blankToNull,
  z
    .string({ error: MESSAGES.linkUrl })
    .nullish()
    .transform((s, ctx) => {
      if (s == null) return null;
      const t = s.trim();
      let u: URL | null = null;
      try {
        u = new URL(t);
      } catch {
        u = null;
      }
      const href = u?.href ?? '';
      if (!u || NOT_ONE_LINE.test(t) || u.protocol !== 'https:' || !u.hostname || u.username || u.password || !/^https:\/\/[^/]/.test(t.toLowerCase()) || chars(href) > LINK_URL_MAX) {
        ctx.addIssue({ code: 'custom', message: MESSAGES.linkUrl });
        return z.NEVER;
      }
      return href;
    }),
);

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})?$/;

/**
 * A date and time from the form: 'YYYY-MM-DDTHH:mm[:ss[.sss]]' read as UTC (the form sends datetime-local values
 * as UTC), or the same with 'Z' or an offset. Impossible dates (30 February, hour 24) are refused, never rolled over.
 */
export function parseFormDate(raw: string): Date | null {
  const m = DATE_RE.exec(raw.trim());
  if (!m) return null;
  const [y, mo, d, h, mi, s = '0', ms = '0'] = m.slice(1, 8) as string[];
  const parts = [Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s), Number(ms.padEnd(3, '0'))] as const;
  const t = Date.UTC(...parts);
  const back = new Date(t);
  if (
    back.getUTCFullYear() !== parts[0] ||
    back.getUTCMonth() !== parts[1] ||
    back.getUTCDate() !== parts[2] ||
    back.getUTCHours() !== parts[3] ||
    back.getUTCMinutes() !== parts[4] ||
    back.getUTCSeconds() !== parts[5]
  ) {
    return null;
  }
  const zone = m[8];
  if (!zone || zone === 'Z') return back;
  const sign = zone[0] === '-' ? -1 : 1;
  const [zh, zm] = zone.slice(1).split(':').map(Number);
  if (zh > 23 || zm > 59) return null;
  return new Date(t - sign * (zh * 60 + zm) * 60_000);
}

const formDate = (msg: string) =>
  z.preprocess(
    blankToNull,
    z.union([z.date(), z.string()], { error: msg }).nullish().transform((v, ctx) => {
      if (v == null) return null;
      const d = v instanceof Date ? (Number.isNaN(v.getTime()) ? null : v) : parseFormDate(v);
      if (!d) {
        ctx.addIssue({ code: 'custom', message: msg });
        return z.NEVER;
      }
      return d;
    }),
  );

/**
 * The admin form for one announcement (create and full edit). Trims text, reads blanks as none, keeps the link only
 * as text plus address together, and stores show once as false for a bar. Field errors carry plain messages
 * (MESSAGES) on the field's path; the cross-field ones go on the field to fix.
 */
export const announcementInput = z
  .object({
    kind: z.enum(KINDS, { error: MESSAGES.kind }),
    tone: z.enum(TONES, { error: MESSAGES.tone }),
    title: oneLine(1, TITLE_MAX, MESSAGES.title, MESSAGES.titleLine),
    body: oneLine(0, BODY_MAX, MESSAGES.body, MESSAGES.bodyLine),
    linkText: oneLine(0, LINK_TEXT_MAX, MESSAGES.linkText, MESSAGES.linkTextLine).transform((s) => s || null),
    linkUrl,
    where: z.enum(WHERES, { error: MESSAGES.where }),
    audience: z.enum(AUDIENCES, { error: MESSAGES.audience }),
    enabled: z.boolean({ error: MESSAGES.onOff }).default(false),
    startsAt: formDate(MESSAGES.startsAt),
    endsAt: formDate(MESSAGES.endsAt),
    showOnce: z.boolean({ error: MESSAGES.showOnce }).default(true),
  })
  .superRefine((v, ctx) => {
    if (v.linkText !== null && v.linkUrl === null) ctx.addIssue({ code: 'custom', path: ['linkUrl'], message: MESSAGES.linkUrlMissing });
    if (v.linkText === null && v.linkUrl !== null) ctx.addIssue({ code: 'custom', path: ['linkText'], message: MESSAGES.linkTextMissing });
    if (v.startsAt && v.endsAt && v.endsAt.getTime() <= v.startsAt.getTime()) ctx.addIssue({ code: 'custom', path: ['endsAt'], message: MESSAGES.order });
  })
  .transform((v) => ({
    kind: v.kind,
    tone: v.tone,
    title: v.title,
    body: v.body,
    linkText: v.linkText,
    linkUrl: v.linkUrl,
    where: v.where,
    audience: v.audience,
    enabled: v.enabled,
    startsAt: v.startsAt,
    endsAt: v.endsAt,
    showOnce: v.kind === 'popup' ? v.showOnce : false,
  }));

/** What the admin form sends (before parsing) and what a valid form becomes. */
export type AnnouncementInput = z.input<typeof announcementInput>;
export type AnnouncementFields = z.output<typeof announcementInput>;
export type AnnouncementField = keyof AnnouncementFields;

/** The first message for each field that is wrong; {} when the form is valid. */
export function announcementErrors(raw: unknown): Partial<Record<AnnouncementField | 'form', string>> {
  const r = announcementInput.safeParse(raw);
  if (r.success) return {};
  const out: Partial<Record<AnnouncementField | 'form', string>> = {};
  for (const issue of r.error.issues) {
    const key = (typeof issue.path[0] === 'string' ? issue.path[0] : 'form') as AnnouncementField | 'form';
    out[key] ??= issue.message;
  }
  return out;
}
