import { reservedNames } from '@/db/schema';
import { buildOverrides, classifyName, type NameVerdict } from '@/lib/pods/policy';
import type { Deps } from '@/lib/pods/service';
import type { AdminMxRequest } from './mx-requests';
import { listMxRequests } from './mx-requests';
import { listNameRequests, listNsRequests, type AdminNameRequest, type AdminNsRequest } from './requests';

export const QUEUE_TYPES = ['all', 'mx', 'ns', 'name', 'decided'] as const;
export type QueueView = (typeof QUEUE_TYPES)[number];
export type QueueKind = 'ns' | 'mx' | 'name';

type Common = { key: string; id: number; pod: string; requester: string; createdAt: string; status: AdminNsRequest['status']; decidedAt: string | null; decidedBy: string | null; decisionNote: string | null; reason: string };
export type QueueItem = (Common & { kind: 'ns'; ns: AdminNsRequest }) | (Common & { kind: 'mx'; mx: AdminMxRequest }) | (Common & { kind: 'name'; name: AdminNameRequest });

export const KIND_LABEL: Record<QueueKind, string> = { mx: 'Email (MX)', ns: 'Nameservers (NS)', name: 'Reserved name' };

const API: Record<QueueKind, string> = { ns: 'ns-requests', mx: 'mx-requests', name: 'name-requests' };
export const decisionUrl = (kind: QueueKind, id: number, decision: 'approve' | 'reject') => `/api/admin/${API[kind]}/${id}/${decision}`;

export const queueView = (raw: string | undefined): QueueView => (QUEUE_TYPES.includes(raw as QueueView) ? (raw as QueueView) : 'all');

const common = (r: { id: number; createdAt: string; status: Common['status']; decidedAt: string | null; decidedBy: string | null; decisionNote: string | null; reason: string }) => ({
  id: r.id,
  createdAt: r.createdAt,
  status: r.status,
  decidedAt: r.decidedAt,
  decidedBy: r.decidedBy,
  decisionNote: r.decisionNote,
  reason: r.reason,
});

export function toItems(ns: AdminNsRequest[], mx: AdminMxRequest[], names: AdminNameRequest[]): QueueItem[] {
  return [
    ...ns.map((r): QueueItem => ({ ...common(r), key: `ns-${r.id}`, kind: 'ns', pod: r.podName, requester: r.owner, ns: r })),
    ...mx.map((r): QueueItem => ({ ...common(r), key: `mx-${r.id}`, kind: 'mx', pod: r.podName, requester: r.owner, mx: r })),
    ...names.map((r): QueueItem => ({ ...common(r), key: `name-${r.id}`, kind: 'name', pod: r.name, requester: r.requester, name: r })),
  ];
}

export type QueueCounts = Record<'all' | QueueKind, number>;

export function openCounts(items: QueueItem[]): QueueCounts {
  const c: QueueCounts = { all: 0, ns: 0, mx: 0, name: 0 };
  for (const i of items) {
    if (i.status !== 'open') continue;
    c.all++;
    c[i.kind]++;
  }
  return c;
}

const byTime = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function queueItems(items: QueueItem[], view: QueueView): QueueItem[] {
  if (view === 'decided') return items.filter((i) => i.status !== 'open').sort((a, b) => byTime(b.decidedAt ?? b.createdAt, a.decidedAt ?? a.createdAt) || byTime(b.key, a.key));
  return items
    .filter((i) => i.status === 'open' && (view === 'all' || i.kind === view))
    .sort((a, b) => byTime(a.createdAt, b.createdAt) || byTime(a.kind, b.kind) || a.id - b.id);
}

export async function loadQueue(deps: Deps): Promise<QueueItem[]> {
  const [ns, mx, names] = await Promise.all([listNsRequests(deps), listMxRequests(deps), listNameRequests(deps)]);
  return toItems(ns, mx, names);
}

export function reservedBecause(name: string, v: NameVerdict): string {
  if (v.kind === 'request') return name.length === 2 ? 'Two-letter name' : 'Generic word';
  if (v.kind === 'ok') return 'No longer on request: anyone could claim it now';
  return `Can't be given out now: ${v.message}`;
}

export async function reservedReasons(deps: Pick<Deps, 'db'>, names: string[]): Promise<Map<string, string>> {
  if (names.length === 0) return new Map();
  const overrides = buildOverrides(await deps.db.select().from(reservedNames));
  return new Map(names.map((n) => [n, reservedBecause(n, classifyName(n, overrides))]));
}
