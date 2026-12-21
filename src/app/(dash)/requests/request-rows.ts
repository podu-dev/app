import { dayText } from '@/lib/dates';
import type { MyMxRequest } from '@/lib/requests/mx';
import type { MyNameRequest } from '@/lib/requests/names';
import type { MyNsRequest } from '@/lib/requests/ns';
import type { RequestStatus } from '@/lib/requests/shared';
import type { SearchParams } from '@/lib/auth/require';

export type RequestKind = 'mx' | 'ns' | 'name';
export type StatusFilter = 'all' | 'open' | 'decided';
export type KindFilter = 'all' | RequestKind;
export type RequestFilter = { status: StatusFilter; kind: KindFilter };

export const KIND_LABEL: Record<RequestKind, string> = { mx: 'Email (MX)', ns: 'Nameservers (NS)', name: 'Reserved name' };
export const STATUS_LABEL: Record<RequestStatus, string> = { open: 'Waiting for review', approved: 'Approved', rejected: 'Rejected' };

/**
 * One row of Requests, built on the server: the pod (or the name asked for), what was asked,
 * when, the status with the admin's note, and the next step. Only what the table shows.
 */
export type RequestRow = {
  key: string;
  /**
   * The row's anchor for an open request ("mx-alice"): one open request per pod and kind, and per name, so it is unique.
   * A new request's confirmation links to /requests#<anchor>. Null once decided.
   */
  anchor: string | null;
  kind: RequestKind;
  name: string;
  /** The line under the kind: the provider, "2 nameservers", or nothing. */
  detail: string | null;
  status: RequestStatus;
  /** The admin's decision note, shown to the requester as written. */
  note: string | null;
  createdAt: string;
  sent: string;
  decided: string | null;
  /** A link to the pod when it is still the user's ("Point it" while an approved name's pod is not pointed yet). */
  action: { href: string; label: string } | null;
};

/** The anchor of a kind's open request for a pod or name: "mx-alice", "ns-alice", "name-ali". */
export const requestAnchor = (kind: RequestKind, name: string) => `${kind}-${name}`;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

/** The user's pods now, by name, with their status ('reserved' = claimed but not pointed yet). */
export type MyPodStatuses = ReadonlyMap<string, { status: string }>;

function podAction(kind: RequestKind, name: string, status: RequestStatus, myPods: MyPodStatuses): RequestRow['action'] {
  const pod = myPods.get(name);
  if (!pod) return null;
  if (kind === 'name' && status !== 'approved') return null;
  // An approved name became a reserved pod: "Point it" until it is pointed, then the pod like any other.
  return { href: `/pods/${name}`, label: kind === 'name' && pod.status === 'reserved' ? 'Point it' : 'Open pod' };
}

function row(kind: RequestKind, name: string, detail: string | null, r: { status: RequestStatus; decisionNote: string | null; createdAt: string; decidedAt: string | null }, i: number, myPods: MyPodStatuses): RequestRow {
  return {
    key: `${kind}-${name}-${r.createdAt}-${i}`,
    anchor: r.status === 'open' ? requestAnchor(kind, name) : null,
    kind,
    name,
    detail,
    status: r.status,
    note: r.decisionNote,
    createdAt: r.createdAt,
    sent: dayText(r.createdAt),
    decided: r.decidedAt ? dayText(r.decidedAt) : null,
    action: podAction(kind, name, r.status, myPods),
  };
}

/** NS, email (MX) and name requests in one list, newest first. `myPods`: the user's pods now, by name. */
export function requestRows(ns: MyNsRequest[], mx: MyMxRequest[], names: MyNameRequest[], myPods: MyPodStatuses): RequestRow[] {
  const rows = [
    ...mx.map((r, i) => row('mx', r.podName, r.provider, r, i, myPods)),
    ...ns.map((r, i) => row('ns', r.podName, plural(r.nameservers.length, 'nameserver'), r, i, myPods)),
    ...names.map((r, i) => row('name', r.name, null, r, i, myPods)),
  ];
  // Newest first; equal times keep the order above (a stable sort).
  return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

const STATUSES: readonly StatusFilter[] = ['all', 'open', 'decided'];
const KINDS: readonly KindFilter[] = ['all', 'mx', 'ns', 'name'];
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const pick = <T extends string>(list: readonly T[], v: string | undefined): T => (list as readonly string[]).includes(v ?? '') ? (v as T) : list[0];

/** The filter from the URL (?status=open|decided, ?type=mx|ns|name); anything else reads as "all". */
export function parseRequestFilter(params: SearchParams): RequestFilter {
  return { status: pick(STATUSES, first(params.status)), kind: pick(KINDS, first(params.type)) };
}

const statusMatches = (r: RequestRow, s: StatusFilter) => s === 'all' || (s === 'open' ? r.status === 'open' : r.status !== 'open');

export function filterRequests(rows: RequestRow[], f: RequestFilter): RequestRow[] {
  return rows.filter((r) => (f.kind === 'all' || r.kind === f.kind) && statusMatches(r, f.status));
}

/** The tab counts for the chosen kind. */
export function statusCounts(rows: RequestRow[], kind: KindFilter): Record<StatusFilter, number> {
  const ofKind = rows.filter((r) => kind === 'all' || r.kind === kind);
  return { all: ofKind.length, open: ofKind.filter((r) => r.status === 'open').length, decided: ofKind.filter((r) => r.status !== 'open').length };
}

/** The /requests URL for a filter; the defaults are left out. */
export function requestsHref(f: RequestFilter): string {
  const q = new URLSearchParams();
  if (f.status !== 'all') q.set('status', f.status);
  if (f.kind !== 'all') q.set('type', f.kind);
  const s = q.toString();
  return s ? `/requests?${s}` : '/requests';
}
