import type { PodState } from '@/lib/pods/lifecycle';
import type { MyPod } from '@/lib/pods/queries';
import { claimedOn, HOST_LABEL } from './[name]/_components/pod-view';

export type PodSummary = {
  name: string;
  state: PodState;
  createdAt: string;
  claimed: string;
  pointsAt: { type: 'CNAME' | 'A' | 'NS'; value: string; host: string } | null;
  reserveBy: string | null;
  records: string;
  lastCheck: { ago: string; result: string } | null;
};

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export function agoText(iso: string, now: Date): string {
  const ms = now.getTime() - new Date(iso).getTime();
  if (!(ms >= MIN)) return 'just now';
  if (ms < HOUR) return `${Math.floor(ms / MIN)} min ago`;
  if (ms < DAY) return `${Math.floor(ms / HOUR)} h ago`;
  const d = Math.floor(ms / DAY);
  return d === 1 ? '1 day ago' : `${d} days ago`;
}

const TYPES = ['CNAME', 'A', 'TXT', 'MX', 'NS'] as const;

function recordCounts(records: MyPod['records']): string {
  const n: Record<(typeof TYPES)[number], number> = { CNAME: 0, A: 0, TXT: 0, MX: 0, NS: 0 };
  for (const set of Object.values(records)) {
    if (set.CNAME) n.CNAME += 1;
    n.A += set.A?.length ?? 0;
    n.TXT += set.TXT?.length ?? 0;
    n.MX += set.MX?.length ?? 0;
    n.NS += set.NS?.length ?? 0;
  }
  const parts = TYPES.filter((t) => n[t] > 0).map((t) => `${n[t]} ${t}`);
  return parts.length > 0 ? parts.join(' · ') : 'None yet';
}

function pointsAt(pod: MyPod): PodSummary['pointsAt'] {
  const root = pod.records['@'];
  if (pod.host === null || !root) return null;
  const host = HOST_LABEL[pod.host] ?? pod.host;
  if (root.CNAME) return { type: 'CNAME', value: root.CNAME, host };
  if (root.A?.length) return { type: 'A', value: root.A.join(', '), host };
  if (root.NS?.length) return { type: 'NS', value: root.NS.join(', '), host };
  return null;
}

const REACH = { true: 'Reachable', false: 'Not reaching', null: 'Checked' } as const;

export function toSummary(pod: MyPod, now: Date): PodSummary {
  return {
    name: pod.name,
    state: pod.state,
    createdAt: pod.createdAt,
    claimed: claimedOn(pod.createdAt),
    pointsAt: pointsAt(pod),
    reserveBy: pod.state.key === 'reserved' && pod.reservedUntil ? claimedOn(pod.reservedUntil) : null,
    records: recordCounts(pod.records),
    lastCheck: pod.lastCheck ? { ago: agoText(pod.lastCheck.at, now), result: REACH[String(pod.lastCheck.reaches) as keyof typeof REACH] } : null,
  };
}
