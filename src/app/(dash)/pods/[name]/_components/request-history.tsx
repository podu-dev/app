import { mxValue, type MxEntry } from '@/lib/pods/records';
import type { RequestStatus } from '@/lib/requests/shared';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import { claimedOn } from './pod-view';
import s from './pod.module.css';

const CHIP: Record<RequestStatus, { label: string; tone: BadgeTone }> = {
  open: { label: 'Open', tone: 'info' },
  approved: { label: 'Approved', tone: 'ok' },
  rejected: { label: 'Rejected', tone: 'bad' },
};

/** A request's status as a Badge: the word is always shown, the dot is decoration. */
export function RequestChip({ status }: { status: RequestStatus }) {
  const c = CHIP[status];
  return (
    <Badge tone={c.tone} dot>
      {c.label}
    </Badge>
  );
}

export type RequestEntry = { status: RequestStatus; createdAt: string; decidedAt: string | null; decisionNote: string | null; detail: string };

export const mxDetail = (r: { provider: string; mailServers: MxEntry[] }) => `${r.provider}: ${r.mailServers.map(mxValue).join(', ')}`;

/** A pod's requests of one kind (email or nameservers): what was asked, the decision and its note. Newest first. */
export function RequestHistory({ title, items }: { title: string; items: RequestEntry[] }) {
  if (items.length === 0) return null;
  return (
    <div className={s.stack}>
      <h3 className={s.h3}>{title}</h3>
      <ul className={s.list} aria-label={title}>
        {items.map((r) => (
          <li key={`${r.createdAt}-${r.detail}`} className={s.item}>
            <span className={s.itemText}>
              <span className={s.itemValue}>{r.detail}</span>
              <span className={s.small}>
                Asked {claimedOn(r.createdAt)}
                {r.decidedAt ? ` · decided ${claimedOn(r.decidedAt)}` : " · we'll email you when it's decided"}
              </span>
              {r.decisionNote && <span className={s.small}>Note: {r.decisionNote}</span>}
            </span>
            <RequestChip status={r.status} />
          </li>
        ))}
      </ul>
    </div>
  );
}
