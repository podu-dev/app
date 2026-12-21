import { describe, expect, it } from 'vitest';
import {
  announcementErrors,
  announcementInput,
  announcementState,
  pickAnnouncements,
  seenKey,
  type Announcement,
  type Viewer,
} from '@/lib/announcements/rules';

const NOW = new Date('2027-01-10T12:00:00Z');
const at = (iso: string) => new Date(iso);
let nextId = 1;

function mk(over: Partial<Announcement> = {}): Announcement {
  const id = over.id ?? nextId++;
  return {
    id,
    kind: 'bar',
    tone: 'info',
    title: `Message ${id}`,
    body: '',
    linkText: null,
    linkUrl: null,
    where: 'both',
    audience: 'everyone',
    enabled: true,
    startsAt: null,
    endsAt: null,
    showOnce: false,
    createdAt: at('2027-01-01T00:00:00Z'),
    updatedAt: at('2027-01-01T00:00:00Z'),
    ...over,
  };
}

describe('announcementState', () => {
  it('off when switched off, whatever the dates', () => {
    expect(announcementState(mk({ enabled: false }), NOW)).toBe('off');
    expect(announcementState(mk({ enabled: false, endsAt: at('2027-01-01T00:00:00Z') }), NOW)).toBe('off');
  });

  it('showing with no dates', () => {
    expect(announcementState(mk(), NOW)).toBe('showing');
  });

  it('the start is inclusive: scheduled one millisecond before, showing at the exact start', () => {
    const a = mk({ startsAt: NOW });
    expect(announcementState(a, new Date(NOW.getTime() - 1))).toBe('scheduled');
    expect(announcementState(a, NOW)).toBe('showing');
  });

  it('the end is exclusive: showing one millisecond before, ended at the exact end', () => {
    const a = mk({ endsAt: NOW });
    expect(announcementState(a, new Date(NOW.getTime() - 1))).toBe('showing');
    expect(announcementState(a, NOW)).toBe('ended');
    expect(announcementState(a, new Date(NOW.getTime() + 1))).toBe('ended');
  });

  it('inside a start and end window it shows; before it is scheduled; after it has ended', () => {
    const a = mk({ startsAt: at('2027-01-10T00:00:00Z'), endsAt: at('2027-01-11T00:00:00Z') });
    expect(announcementState(a, at('2027-01-09T23:59:59Z'))).toBe('scheduled');
    expect(announcementState(a, NOW)).toBe('showing');
    expect(announcementState(a, at('2027-01-11T00:00:00Z'))).toBe('ended');
  });
});

describe('pickAnnouncements', () => {
  const pick = (rows: Announcement[], site: 'dash' | 'www', viewer: Viewer) => pickAnnouncements(rows, { now: NOW, site, viewer });

  it('one bar and one popup, each the newest by created time', () => {
    const oldBar = mk({ createdAt: at('2027-01-01T00:00:00Z') });
    const newBar = mk({ createdAt: at('2027-01-05T00:00:00Z') });
    const oldPopup = mk({ kind: 'popup', showOnce: true, createdAt: at('2027-01-02T00:00:00Z') });
    const newPopup = mk({ kind: 'popup', showOnce: true, createdAt: at('2027-01-03T00:00:00Z') });
    expect(pick([oldBar, newPopup, newBar, oldPopup], 'dash', 'anon')).toEqual({ bar: newBar, popup: newPopup });
  });

  it('with the same created time, the greater id wins', () => {
    const t = at('2027-01-04T00:00:00Z');
    const a = mk({ id: 501, createdAt: t });
    const b = mk({ id: 502, createdAt: t });
    expect(pick([b, a], 'dash', 'anon').bar).toBe(b);
    expect(pick([a, b], 'dash', 'anon').bar).toBe(b);
  });

  it('nothing on: both null', () => {
    expect(pick([], 'dash', 'admin')).toEqual({ bar: null, popup: null });
  });

  it('off, scheduled and ended rows never show, even when newer', () => {
    const shown = mk({ createdAt: at('2027-01-01T00:00:00Z') });
    const off = mk({ enabled: false, createdAt: at('2027-01-09T00:00:00Z') });
    const later = mk({ startsAt: at('2027-01-11T00:00:00Z'), createdAt: at('2027-01-09T00:00:00Z') });
    const over = mk({ endsAt: at('2027-01-10T00:00:00Z'), createdAt: at('2027-01-09T00:00:00Z') });
    expect(pick([shown, off, later, over], 'dash', 'admin').bar).toBe(shown);
  });

  it('audience ladder on dash: everyone for all, signed in for users and admins, admins for admins only', () => {
    const everyone = mk({ audience: 'everyone', createdAt: at('2027-01-01T00:00:00Z') });
    const signedIn = mk({ audience: 'signed_in', createdAt: at('2027-01-02T00:00:00Z') });
    const admins = mk({ audience: 'admins', createdAt: at('2027-01-03T00:00:00Z') });
    const rows = [everyone, signedIn, admins];
    expect(pick(rows, 'dash', 'anon').bar).toBe(everyone);
    expect(pick(rows, 'dash', 'user').bar).toBe(signedIn);
    expect(pick(rows, 'dash', 'admin').bar).toBe(admins);
    expect(pick([signedIn], 'dash', 'anon').bar).toBeNull();
    expect(pick([admins], 'dash', 'user').bar).toBeNull();
  });

  it('www only ever gets audience everyone, whoever the viewer is said to be', () => {
    const signedIn = mk({ audience: 'signed_in' });
    const admins = mk({ audience: 'admins' });
    for (const viewer of ['anon', 'user', 'admin'] as const) {
      expect(pick([signedIn, admins], 'www', viewer)).toEqual({ bar: null, popup: null });
    }
  });

  it('where: dash gets dash and both; www gets www and both', () => {
    const dash = mk({ where: 'dash' });
    const www = mk({ where: 'www' });
    const both = mk({ where: 'both' });
    expect(pick([dash], 'dash', 'anon').bar).toBe(dash);
    expect(pick([dash], 'www', 'anon').bar).toBeNull();
    expect(pick([www], 'www', 'anon').bar).toBe(www);
    expect(pick([www], 'dash', 'anon').bar).toBeNull();
    expect(pick([both], 'dash', 'anon').bar).toBe(both);
    expect(pick([both], 'www', 'anon').bar).toBe(both);
  });

  it('a bar and a popup do not compete with each other', () => {
    const bar = mk({ kind: 'bar', createdAt: at('2027-01-01T00:00:00Z') });
    const popup = mk({ kind: 'popup', showOnce: true, createdAt: at('2027-01-09T00:00:00Z') });
    expect(pick([bar, popup], 'dash', 'anon')).toEqual({ bar, popup });
  });
});

describe('seenKey', () => {
  it('is the id and the last edit time, so an edit makes a show-once popup show again', () => {
    const a = mk({ id: 7, updatedAt: at('2027-01-01T00:00:00Z') });
    expect(seenKey(a)).toBe(`podu-announcement-7-${at('2027-01-01T00:00:00Z').getTime()}`);
    const edited = { ...a, updatedAt: at('2027-01-02T00:00:00Z') };
    expect(seenKey(edited)).not.toBe(seenKey(a));
    expect(seenKey({ ...a, id: 8 })).not.toBe(seenKey(a));
  });
});

describe('announcementInput', () => {
  const base = { kind: 'bar', tone: 'info', title: 'Planned maintenance', body: 'Short pause on Sunday.', where: 'both', audience: 'everyone' };
  const ok = (over: Record<string, unknown> = {}) => {
    const r = announcementInput.safeParse({ ...base, ...over });
    if (!r.success) throw new Error(JSON.stringify(r.error.issues));
    return r.data;
  };
  const errors = (over: Record<string, unknown>) => announcementErrors({ ...base, ...over });

  it('trims, fills defaults and gives Dates', () => {
    expect(ok({ title: '  Hello  ', body: '  Hi there.  ' })).toEqual({
      kind: 'bar',
      tone: 'info',
      title: 'Hello',
      body: 'Hi there.',
      linkText: null,
      linkUrl: null,
      where: 'both',
      audience: 'everyone',
      enabled: false,
      startsAt: null,
      endsAt: null,
      showOnce: false,
    });
    expect(ok({ body: undefined }).body).toBe('');
    expect(ok({ body: null }).body).toBe('');
  });

  it('no errors for a valid form', () => {
    expect(announcementErrors(base)).toEqual({});
  });

  it('title: 1 to 80 characters after trimming, counted as characters', () => {
    expect(errors({ title: '   ' })).toEqual({ title: 'Write a title of 1 to 80 characters.' });
    expect(errors({ title: 'x'.repeat(81) })).toEqual({ title: 'Write a title of 1 to 80 characters.' });
    expect(ok({ title: 'x'.repeat(80) }).title).toHaveLength(80);
    // 80 emoji are 80 characters (as Postgres counts them), though 160 UTF-16 units.
    expect(ok({ title: '🎉'.repeat(80) }).title).toBe('🎉'.repeat(80));
    expect(errors({ title: '🎉'.repeat(81) })).toEqual({ title: 'Write a title of 1 to 80 characters.' });
  });

  it('text: up to 300 characters, may be empty', () => {
    expect(ok({ body: '' }).body).toBe('');
    expect(ok({ body: 'y'.repeat(300) }).body).toHaveLength(300);
    expect(errors({ body: 'y'.repeat(301) })).toEqual({ body: 'Keep the text to 300 characters or fewer.' });
  });

  it('plain text on one line: no newlines or control characters; angle brackets are allowed (shown as text)', () => {
    expect(errors({ title: 'Line one\nLine two' })).toEqual({ title: 'Keep the title to one line of plain text.' });
    expect(errors({ title: 'Bell\u0007' })).toEqual({ title: 'Keep the title to one line of plain text.' });
    expect(errors({ body: 'One.\r\nTwo.' })).toEqual({ body: 'Keep the text to one paragraph of plain text.' });
    expect(errors({ body: 'Tab\there' })).toEqual({ body: 'Keep the text to one paragraph of plain text.' });
    expect(errors({ body: 'Sep\u2028here' })).toEqual({ body: 'Keep the text to one paragraph of plain text.' });
    expect(errors({ linkText: 'Read\nmore', linkUrl: 'https://example.com' })).toEqual({ linkText: 'Keep the link text to one line of plain text.' });
    expect(ok({ title: '<b>Bold?</b> & more' }).title).toBe('<b>Bold?</b> & more');
  });

  it('link: text and address both or neither', () => {
    expect(errors({ linkText: 'Read more' })).toEqual({ linkUrl: 'Add the link address, or remove the link text.' });
    expect(errors({ linkUrl: 'https://example.com/news' })).toEqual({ linkText: 'Add the link text, or remove the address.' });
    expect(ok({ linkText: '', linkUrl: '  ' })).toMatchObject({ linkText: null, linkUrl: null });
    expect(ok({ linkText: ' Read more ', linkUrl: ' https://www.podu.dev/rules ' })).toMatchObject({ linkText: 'Read more', linkUrl: 'https://www.podu.dev/rules' });
  });

  it('link text: up to 60 characters', () => {
    expect(ok({ linkText: 'z'.repeat(60), linkUrl: 'https://example.com' }).linkText).toHaveLength(60);
    expect(errors({ linkText: 'z'.repeat(61), linkUrl: 'https://example.com' })).toEqual({ linkText: 'Keep the link text to 60 characters or fewer.' });
  });

  it('link address: https only, with a host, no sign-in part, up to 500 characters', () => {
    const msg = { linkUrl: 'Use a full address that starts with https://.' };
    for (const bad of ['http://example.com', 'javascript:alert(1)', 'ftp://example.com', 'example.com', 'https://', 'https:///path', '//example.com', 'data:text/html,hi', 'https://user:pw@example.com/']) {
      expect(errors({ linkText: 'Go', linkUrl: bad }), bad).toEqual(msg);
    }
    expect(errors({ linkText: 'Go', linkUrl: `https://example.com/${'a'.repeat(481)}` })).toEqual(msg);
    expect(ok({ linkText: 'Go', linkUrl: 'HTTPS://Example.com' }).linkUrl).toBe('https://example.com/');
  });

  it('dates: optional; a form value without a zone is read as UTC; ISO with a zone is kept', () => {
    expect(ok({ startsAt: '', endsAt: null })).toMatchObject({ startsAt: null, endsAt: null });
    expect(ok({ startsAt: '2027-02-09T08:00' }).startsAt).toEqual(new Date('2027-02-09T08:00:00Z'));
    expect(ok({ endsAt: '2027-02-09T08:00:30' }).endsAt).toEqual(new Date('2027-02-09T08:00:30Z'));
    expect(ok({ startsAt: '2027-02-09T10:00:00+02:00' }).startsAt).toEqual(new Date('2027-02-09T08:00:00Z'));
    expect(ok({ startsAt: '2027-02-09T08:00:00.000Z' }).startsAt).toEqual(new Date('2027-02-09T08:00:00Z'));
  });

  it('dates: impossible or unreadable values are refused', () => {
    expect(errors({ startsAt: '2027-02-30T08:00' })).toEqual({ startsAt: 'Pick a real start date and time.' });
    expect(errors({ startsAt: 'tomorrow' })).toEqual({ startsAt: 'Pick a real start date and time.' });
    expect(errors({ endsAt: '2027-13-01T00:00' })).toEqual({ endsAt: 'Pick a real end date and time.' });
    expect(errors({ endsAt: '2027-01-01T24:00' })).toEqual({ endsAt: 'Pick a real end date and time.' });
  });

  it('the end must come after the start', () => {
    expect(errors({ startsAt: '2027-02-09T08:00', endsAt: '2027-02-09T08:00' })).toEqual({ endsAt: 'The end must be after the start.' });
    expect(errors({ startsAt: '2027-02-09T08:00', endsAt: '2027-02-08T08:00' })).toEqual({ endsAt: 'The end must be after the start.' });
    expect(ok({ startsAt: '2027-02-09T08:00', endsAt: '2027-02-09T08:01' }).endsAt).toEqual(new Date('2027-02-09T08:01:00Z'));
  });

  it('choices must come from the lists', () => {
    expect(errors({ kind: 'banner' })).toEqual({ kind: 'Choose a bar or a popup.' });
    expect(errors({ tone: 'red' })).toEqual({ tone: 'Choose info or warning.' });
    expect(errors({ where: 'everywhere' })).toEqual({ where: 'Choose where it shows.' });
    expect(errors({ audience: 'friends' })).toEqual({ audience: 'Choose who sees it.' });
  });

  it('show once: popups keep the choice (default on); bars always store false', () => {
    expect(ok({ kind: 'popup' }).showOnce).toBe(true);
    expect(ok({ kind: 'popup', showOnce: false }).showOnce).toBe(false);
    expect(ok({ kind: 'bar', showOnce: true }).showOnce).toBe(false);
  });

  it('enabled: defaults to off; a boolean is kept', () => {
    expect(ok().enabled).toBe(false);
    expect(ok({ enabled: true }).enabled).toBe(true);
  });

  it('every field error at once when several are wrong', () => {
    expect(announcementErrors({ kind: 'bar', tone: 'info', title: '', body: 'b'.repeat(301), where: 'both', audience: 'everyone', linkText: 'x', linkUrl: 'http://x' })).toEqual({
      title: 'Write a title of 1 to 80 characters.',
      body: 'Keep the text to 300 characters or fewer.',
      linkUrl: 'Use a full address that starts with https://.',
    });
  });

  it('user-facing messages use no dashes', () => {
    const all = Object.values(
      announcementErrors({ kind: 'x', tone: 'x', title: '', body: '\n', where: 'x', audience: 'x', linkText: 'x'.repeat(61), linkUrl: 'http://x', startsAt: 'x', endsAt: 'y' }),
    ).join(' ');
    expect(all).not.toMatch(/[\u2013\u2014]| - /);
  });
});
