/**
 * The one status model every view derives from (the domain lifecycle). Pure, no server imports: client components
 * use it too. The database status is the source; the display state adds the DNS error and the last scan.
 */
import type { LastScan } from '@/db/schema';
import { PERMANENT_DNS_ERROR } from './constants';

export type PodStateKey = 'reserved' | 'setting-up' | 'needs-attention' | 'live' | 'not-reaching' | 'suspended' | 'deleting';
export type PodTone = 'info' | 'ok' | 'warn' | 'danger' | 'muted';
/** daysLeft only for `reserved`: whole days left on the pointing clock, rounded up, never below 0. */
export type PodState = { key: PodStateKey; label: string; tone: PodTone; daysLeft?: number };
/** What podState reads from a pods row (Date from the database, ISO string from an API). */
export type PodStateInput = {
  status: string;
  dnsError: string | null;
  lastScan: LastScan | null;
  reservedUntil: Date | string | null;
};

/** Activity and Admin views only: the pod row is gone once released. */
export const RELEASED_LABEL = 'Released';

const DAY_MS = 86_400_000;
// Reserved is a neutral outline: nothing is wrong yet; Setting up is normal progress (info).
const STATE = {
  reserved: { label: 'Reserved · not pointed yet', tone: 'muted' },
  'setting-up': { label: 'Setting up', tone: 'info' },
  'needs-attention': { label: 'Needs attention', tone: 'warn' },
  live: { label: 'Live', tone: 'ok' },
  'not-reaching': { label: 'Not reaching site', tone: 'warn' },
  suspended: { label: 'Taken down', tone: 'danger' },
  deleting: { label: 'Releasing…', tone: 'muted' },
} as const satisfies Record<PodStateKey, { label: string; tone: PodTone }>;

const state = (key: PodStateKey): PodState => ({ key, ...STATE[key] });

/** Whole days from `now` until `until`, rounded up, never below 0 (an unreadable date reads as 0). */
export function daysLeft(until: Date | string | null, now: Date): number {
  const end = until === null ? NaN : new Date(until).getTime();
  if (Number.isNaN(end)) return 0;
  return Math.max(0, Math.ceil((end - now.getTime()) / DAY_MS));
}

export function podState(row: PodStateInput, now: Date): PodState {
  if (row.status === 'suspended') return state('suspended');
  if (row.status === 'deleting') return state('deleting');
  if (row.dnsError?.startsWith(PERMANENT_DNS_ERROR)) return state('needs-attention');
  switch (row.status) {
    case 'reserved':
      return { ...state('reserved'), daysLeft: daysLeft(row.reservedUntil, now) };
    case 'pending':
      return state('setting-up');
    case 'broken':
      return state('not-reaching');
    default:
      return row.lastScan?.reaches === false ? state('not-reaching') : state('live');
  }
}

/**
 * The word on a status badge in a row that already says where the pod points: a reserved pod's row shows "Not pointed
 * yet" next to it, so its badge reads "Reserved". Every other state keeps its full label.
 */
export function stateBadgeLabel(state: Pick<PodState, 'key' | 'label'>): string {
  return state.key === 'reserved' ? 'Reserved' : state.label;
}

/**
 * The pointing clock in words: "13 days left to point it", "Less than a day left to point it" (daysLeft rounds up, so 1
 * means under 24 hours), "Last day to point it" (the clock has run out; the release job hasn't run yet).
 */
export function daysLeftText(n: number): string {
  if (n <= 0) return 'Last day to point it';
  return n === 1 ? 'Less than a day left to point it' : `${n} days left to point it`;
}

/** The clock in a list line ("Not pointed yet · 13 days left"): "13 days left", "less than a day left", "last day". */
export function daysLeftShort(n: number): string {
  if (n <= 0) return 'last day';
  return n === 1 ? 'less than a day left' : `${n} days left`;
}
