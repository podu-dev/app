import { describe, expect, it } from 'vitest';
import { parseMxLines, parseNsLines } from '@/app/(dash)/requests/new/parse';
import { reservedLine } from '@/app/(dash)/account/reserved-line';
import { requestAvailability } from '@/lib/requests/availability';
import { ageText, dayText } from '@/lib/dates';

describe('New request: the MX and NS boxes', () => {
  it('MX: one per line, priority first; a bare host is priority 10; normalised; blank lines skipped', () => {
    expect(parseMxLines('0 Alice.Mail.Protection.Outlook.com.\n\n  20 mx2.example.com  \nmx3.example.com')).toEqual({
      ok: true,
      value: [
        { priority: 0, host: 'alice.mail.protection.outlook.com' },
        { priority: 20, host: 'mx2.example.com' },
        { priority: 10, host: 'mx3.example.com' },
      ],
    });
  });

  it('MX: the API rules and messages (count, priority, host shape, three words)', () => {
    expect(parseMxLines('')).toEqual({ ok: false, error: 'Add 1 to 5 MX records.' });
    expect(parseMxLines('99999 mx.example.com')).toEqual({ ok: false, error: 'An MX priority is a whole number from 0 to 65535.' });
    expect(parseMxLines('10 mx.example.com extra')).toMatchObject({ ok: false, error: expect.stringContaining('priority and a host') });
    expect(parseMxLines('10 203.0.113.5')).toMatchObject({ ok: false });
    expect(parseMxLines(Array.from({ length: 6 }, (_, i) => `${i} mx${i}.example.com`).join('\n'))).toEqual({ ok: false, error: 'Add 1 to 5 MX records.' });
  });

  it('NS: 2 to 6 different host names, normalised', () => {
    expect(parseNsLines('NS1.Example.com.\nns2.example.com')).toEqual({ ok: true, value: ['ns1.example.com', 'ns2.example.com'] });
    expect(parseNsLines('ns1.example.com')).toEqual({ ok: false, error: 'Enter 2 to 6 nameservers.' });
    expect(parseNsLines('ns1.example.com\nNS1.example.com')).toEqual({ ok: false, error: 'Each nameserver must be different.' });
  });
});

describe('Request availability (pre-launch gate)', () => {
  it('before launch only admins; a banned account never', () => {
    // Early access: every request type opens on launch day (admins can test them).
    expect(requestAvailability({ type: 'mx', prelaunch: true, admin: false, banned: false })).toEqual({ kind: 'prelaunch', reason: 'Email (MX) requests open on 9 February 2027.' });
    expect(requestAvailability({ type: 'mx', prelaunch: true, admin: true, banned: false })).toEqual({ kind: 'open' });
    expect(requestAvailability({ type: 'mx', prelaunch: false, admin: false, banned: false })).toEqual({ kind: 'open' });
    expect(requestAvailability({ type: 'ns', prelaunch: true, admin: false, banned: false })).toEqual({ kind: 'prelaunch', reason: 'NS delegation opens on 9 February 2027.' });
    expect(requestAvailability({ type: 'name', prelaunch: true, admin: false, banned: false })).toEqual({ kind: 'prelaunch', reason: 'Name requests open on 9 February 2027.' });
    expect(requestAvailability({ type: 'ns', prelaunch: true, admin: true, banned: false })).toEqual({ kind: 'open' });
    expect(requestAvailability({ type: 'name', prelaunch: false, admin: false, banned: false })).toEqual({ kind: 'open' });
    expect(requestAvailability({ type: 'mx', prelaunch: false, admin: true, banned: true })).toEqual({ kind: 'banned', reason: "Your account can't send requests." });
    expect(requestAvailability({ type: 'ns', prelaunch: true, admin: false, banned: true }).kind).toBe('banned');
  });
});

describe('Account: dates and the reserved countdown', () => {
  it('countdown line for reserved pods only', () => {
    expect(reservedLine({ state: { key: 'reserved', label: 'Reserved', tone: 'muted', daysLeft: 13 }, reservedUntil: '2026-12-06T10:00:00.000Z' })).toBe('13 days left · Point it by 6 Dec 2026');
    expect(reservedLine({ state: { key: 'reserved', label: 'Reserved', tone: 'muted', daysLeft: 1 }, reservedUntil: '2026-11-24T08:00:00.000Z' })).toBe('Less than a day left · Point it by 24 Nov 2026');
    expect(reservedLine({ state: { key: 'reserved', label: 'Reserved', tone: 'muted', daysLeft: 0 }, reservedUntil: '2026-11-23T20:00:00.000Z' })).toBe('Last day · Point it by 23 Nov 2026');
    expect(reservedLine({ state: { key: 'live', label: 'Live', tone: 'ok' }, reservedUntil: null })).toBeNull();
  });

  it('dayText and ageText', () => {
    expect(dayText('2024-03-14T00:00:00Z')).toBe('14 Mar 2024');
    expect(dayText('nope')).toBe('');
    const now = new Date('2026-11-23T00:00:00Z');
    expect(ageText('2024-03-14T00:00:00Z', now)).toBe('2 years, 8 months');
    expect(ageText('2025-11-23T00:00:00Z', now)).toBe('1 year');
    expect(ageText('2026-10-01T00:00:00Z', now)).toBe('1 month');
    expect(ageText('2026-11-01T00:00:00Z', now)).toBe('less than a month');
  });
});
