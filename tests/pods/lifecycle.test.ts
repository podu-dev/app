import { describe, it, expect } from 'vitest';
import { daysLeftText, podState, RELEASED_LABEL, stateBadgeLabel, type PodStateInput } from '@/lib/pods/lifecycle';
import { PERMANENT_DNS_ERROR } from '@/lib/pods/service';

const NOW = new Date('2026-11-22T12:00:00Z');
const DAY = 86_400_000;
const at = (ms: number) => new Date(NOW.getTime() + ms);
const row = (over: Partial<PodStateInput> = {}): PodStateInput => ({ status: 'active', dnsError: null, lastScan: null, reservedUntil: null, ...over });
const scan = (reaches: boolean | undefined) => ({ at: NOW.toISOString(), safe_browsing: false, resolves: true, ...(reaches === undefined ? {} : { reaches }) });

describe('podState', () => {
  it.each([
    ['reserved', row({ status: 'reserved', reservedUntil: at(14 * DAY) }), { key: 'reserved', label: 'Reserved · not pointed yet', tone: 'muted', daysLeft: 14 }],
    ['setting-up', row({ status: 'pending' }), { key: 'setting-up', label: 'Setting up', tone: 'info' }],
    ['setting-up (retryable error)', row({ status: 'pending', dnsError: 'timeout' }), { key: 'setting-up', label: 'Setting up', tone: 'info' }],
    ['needs-attention (pending)', row({ status: 'pending', dnsError: PERMANENT_DNS_ERROR + 'refused' }), { key: 'needs-attention', label: 'Needs attention', tone: 'warn' }],
    ['needs-attention (active)', row({ status: 'active', dnsError: PERMANENT_DNS_ERROR + 'refused' }), { key: 'needs-attention', label: 'Needs attention', tone: 'warn' }],
    ['live (no scan)', row({ status: 'active' }), { key: 'live', label: 'Live', tone: 'ok' }],
    ['live (reaches)', row({ status: 'active', lastScan: scan(true) }), { key: 'live', label: 'Live', tone: 'ok' }],
    ['live (old scan without reaches)', row({ status: 'active', lastScan: scan(undefined) }), { key: 'live', label: 'Live', tone: 'ok' }],
    ['not-reaching (active, scan says no)', row({ status: 'active', lastScan: scan(false) }), { key: 'not-reaching', label: 'Not reaching site', tone: 'warn' }],
    ['not-reaching (broken)', row({ status: 'broken' }), { key: 'not-reaching', label: 'Not reaching site', tone: 'warn' }],
    ['suspended', row({ status: 'suspended' }), { key: 'suspended', label: 'Taken down', tone: 'danger' }],
    ['suspended wins over a permanent error', row({ status: 'suspended', dnsError: PERMANENT_DNS_ERROR + 'x' }), { key: 'suspended', label: 'Taken down', tone: 'danger' }],
    ['deleting', row({ status: 'deleting' }), { key: 'deleting', label: 'Releasing…', tone: 'muted' }],
    ['deleting wins over a permanent error', row({ status: 'deleting', dnsError: PERMANENT_DNS_ERROR + 'x' }), { key: 'deleting', label: 'Releasing…', tone: 'muted' }],
  ])('%s', (_label, input, want) => {
    expect(podState(input, NOW)).toEqual(want);
  });

  it('a reserved pod with a permanent DNS error needs attention', () => {
    expect(podState(row({ status: 'reserved', reservedUntil: at(3 * DAY), dnsError: PERMANENT_DNS_ERROR + 'x' }), NOW).key).toBe('needs-attention');
  });

  it.each([
    [14 * DAY, 14],
    [13 * DAY + 1, 14],
    [13 * DAY, 13],
    [DAY + 1, 2],
    [DAY, 1],
    [1, 1],
    [0, 0],
    [-5 * DAY, 0],
  ])('daysLeft for %i ms left is %i', (ms, days) => {
    expect(podState(row({ status: 'reserved', reservedUntil: at(ms) }), NOW).daysLeft).toBe(days);
  });

  it('accepts reservedUntil as an ISO string (client components)', () => {
    expect(podState(row({ status: 'reserved', reservedUntil: at(2 * DAY).toISOString() }), NOW).daysLeft).toBe(2);
  });

  it('a reserved pod without a date reads as 0 days left', () => {
    expect(podState(row({ status: 'reserved', reservedUntil: null }), NOW).daysLeft).toBe(0);
  });
});

describe('daysLeftText', () => {
  it.each([
    [14, '14 days left to point it'],
    [13, '13 days left to point it'],
    [2, '2 days left to point it'],
    [1, 'Less than a day left to point it'],
    [0, 'Last day to point it'],
  ])('%i → %s', (n, text) => {
    expect(daysLeftText(n)).toBe(text);
  });
});

it('exports the released label for activity views', () => {
  expect(RELEASED_LABEL).toBe('Released');
});

describe('tones and badge labels', () => {
  it('Reserved is a neutral outline (muted), Setting up stays info: normal progress, not a warning', () => {
    expect(podState(row({ status: 'reserved', reservedUntil: at(DAY) }), NOW).tone).toBe('muted');
    expect(podState(row({ status: 'pending' }), NOW).tone).toBe('info');
  });

  it('the badge says "Reserved" where the row already says it is not pointed; every other state keeps its label', () => {
    expect(stateBadgeLabel(podState(row({ status: 'reserved', reservedUntil: at(DAY) }), NOW))).toBe('Reserved');
    expect(stateBadgeLabel(podState(row({ status: 'active' }), NOW))).toBe('Live');
    expect(stateBadgeLabel(podState(row({ status: 'broken' }), NOW))).toBe('Not reaching site');
  });
});
