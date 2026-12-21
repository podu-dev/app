import type { PodStateKey } from '@/lib/pods/lifecycle';
import type { PodSummary } from './pod-summary';

/**
 * My Pods search, status filter and sort, kept in the URL (?q=&status=&sort=) so they survive a reload. Pure: the
 * server page parses the first render's query with it, the client list applies it (a user has at most 100 pods).
 */
/** A state, or `needs-you`: every pod that isn't reaching its site or whose records couldn't be applied. */
export type StatusFilter = 'all' | 'needs-you' | Exclude<PodStateKey, 'deleting'>;
export type SortKey = 'action' | 'name' | 'newest' | 'oldest';
export type ListQuery = { q: string; status: StatusFilter; sort: SortKey };

export const STATUS_FILTERS: readonly { key: StatusFilter; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'needs-you', label: 'Needs you' },
  { key: 'reserved', label: 'Reserved' },
  { key: 'setting-up', label: 'Setting up' },
  { key: 'live', label: 'Live' },
  { key: 'not-reaching', label: 'Not reaching site' },
  { key: 'needs-attention', label: 'Needs attention' },
  { key: 'suspended', label: 'Taken down' },
];
export const SORTS: readonly { key: SortKey; label: string }[] = [
  { key: 'action', label: 'Needs action first' },
  { key: 'name', label: 'Name' },
  { key: 'newest', label: 'Newest first' },
  { key: 'oldest', label: 'Oldest first' },
];
export const DEFAULT_QUERY: ListQuery = { q: '', status: 'all', sort: 'action' };

const NAME_MAX = 63;
/** A search is matched against pod names, so it keeps only what a name can hold. */
export const normaliseSearch = (raw: string): string => raw.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, NAME_MAX);

type Params = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined): string => (Array.isArray(v) ? (v[0] ?? '') : (v ?? ''));
const oneOf = <K extends string>(list: readonly { key: K }[], raw: string, fallback: K): K => list.find((x) => x.key === raw)?.key ?? fallback;

export function parseListQuery(params: Params): ListQuery {
  return {
    q: normaliseSearch(first(params.q)),
    status: oneOf(STATUS_FILTERS, first(params.status), DEFAULT_QUERY.status),
    sort: oneOf(SORTS, first(params.sort), DEFAULT_QUERY.sort),
  };
}

/** The query string for `q` without the leading "?", defaults left out ("" for the defaults). */
export function listQueryString(q: ListQuery): string {
  const p = new URLSearchParams();
  if (q.q) p.set('q', q.q);
  if (q.status !== DEFAULT_QUERY.status) p.set('status', q.status);
  if (q.sort !== DEFAULT_QUERY.sort) p.set('sort', q.sort);
  return p.toString();
}

/** "Needs action first": what the owner must act on comes first; reserved pods by fewest days left. */
const URGENCY: Record<PodStateKey, number> = {
  'needs-attention': 0,
  reserved: 1,
  'not-reaching': 2,
  'setting-up': 3,
  live: 4,
  suspended: 5,
  deleting: 6,
};
const byName = (a: PodSummary, b: PodSummary) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
const age = (p: PodSummary) => new Date(p.createdAt).getTime();
const COMPARE: Record<SortKey, (a: PodSummary, b: PodSummary) => number> = {
  action: (a, b) =>
    URGENCY[a.state.key] - URGENCY[b.state.key] || (a.state.daysLeft ?? 0) - (b.state.daysLeft ?? 0) || byName(a, b),
  name: byName,
  newest: (a, b) => age(b) - age(a) || byName(a, b),
  oldest: (a, b) => age(a) - age(b) || byName(a, b),
};

/** The states that count as "Needs you". */
export const NEEDS_YOU: readonly PodStateKey[] = ['not-reaching', 'needs-attention'];

/** Whether pod state `key` passes status filter `f`. */
export const matchesStatus = (key: PodStateKey, f: StatusFilter): boolean =>
  f === 'all' || (f === 'needs-you' ? NEEDS_YOU.includes(key) : key === f);

export function applyListQuery(pods: readonly PodSummary[], q: ListQuery): PodSummary[] {
  return pods
    .filter((p) => matchesStatus(p.state.key, q.status) && (!q.q || p.name.includes(q.q)))
    .sort(COMPARE[q.sort]);
}
