import type { LastScan } from '@/db/schema';
import { PERMANENT_DNS_ERROR } from './constants';

export type PodStateKey = 'reserved' | 'setting-up' | 'needs-attention' | 'live' | 'not-reaching' | 'suspended' | 'deleting';
export type PodTone = 'info' | 'ok' | 'warn' | 'danger' | 'muted';
export type PodState = { key: PodStateKey; label: string; tone: PodTone; daysLeft?: number };
export type PodStateInput = {
  status: string;
  dnsError: string | null;
  lastScan: LastScan | null;
  reservedUntil: Date | string | null;
};

export const RELEASED_LABEL = 'Released';

const DAY_MS = 86_400_000;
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

export function stateBadgeLabel(state: Pick<PodState, 'key' | 'label'>): string {
  return state.key === 'reserved' ? 'Reserved' : state.label;
}

export function daysLeftText(n: number): string {
  if (n <= 0) return 'Last day to point it';
  return n === 1 ? 'Less than a day left to point it' : `${n} days left to point it`;
}

export function daysLeftShort(n: number): string {
  if (n <= 0) return 'last day';
  return n === 1 ? 'less than a day left' : `${n} days left`;
}
