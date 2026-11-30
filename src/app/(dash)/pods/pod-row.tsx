import Link from 'next/link';
import btn from '@/components/button.module.css';
import { StateChip } from '@/components/dash/state-chip';
import { Icon } from '@/components/ui/icon';
import { Addr, RecLine } from '@/components/ui/rec-line';
import { daysLeftShort } from '@/lib/pods/lifecycle';
import type { PodSummary } from './pod-summary';
import s from './my-pods.module.css';

type Key = PodSummary['state']['key'];

const NOTE: Partial<Record<Key, React.ReactNode>> = {
  'setting-up': 'We created the records. It goes live as soon as your host answers for this address.',
  'needs-attention': "We couldn't apply this pod's DNS records. Open it to check where it points.",
  'not-reaching': "Your host isn't answering for this address. Check the domain settings at your host.",
  suspended: (
    <>
      Taken down for breaking the rules. You can&apos;t change it. Contact <a href="mailto:abuse@podu.dev">abuse@podu.dev</a> if you think this is a
      mistake.
    </>
  ),
  deleting: "Releasing… We're removing its DNS records. This finishes within a few minutes.",
};
const NOTE_TONE: Partial<Record<Key, string>> = { 'needs-attention': s.noteWarn, 'not-reaching': s.noteWarn, suspended: s.noteBad, reserved: s.noteWarn };

export function PodRow({ pod }: { pod: PodSummary }) {
  const href = `/pods/${pod.name}`;
  const address = `${pod.name}.podu.dev`;
  const key = pod.state.key;
  const isReserved = key === 'reserved';
  const verb = isReserved ? 'Point it' : key === 'suspended' || key === 'deleting' ? 'View' : 'Manage';
  const note = isReserved ? (
    <>
      Point it by <b>{pod.reserveBy}</b> or the name is released and anyone can claim it. We&apos;ll email you when 7 days and 1 day are left.
    </>
  ) : (
    NOTE[key]
  );
  const facts = isReserved ? `Claimed ${pod.claimed}` : `${pod.records} · claimed ${pod.claimed}`;

  return (
    <article className={s.pod} aria-label={address}>
      <div className={s.grid}>
        <div className={s.first}>
          <RecLine
            from={
              <h2 className={s.addrHeading}>
                <Addr name={pod.name} href={href} size="md" />
              </h2>
            }
            target={pod.pointsAt?.value ?? null}
            none={isReserved ? 'Not pointed yet' : 'Not pointed'}
          />
          <span className={s.small}>{facts}</span>
        </div>
        <div className={s.host}>
          <span className={s.cellLabel}>Host: </span>
          {pod.pointsAt ? <span>{pod.pointsAt.host}</span> : <span className={s.muted}>None yet</span>}
        </div>
        <div className={s.status}>
          <StateChip state={pod.state} short />
          {isReserved && <span className={s.small}>{daysLeftShort(pod.state.daysLeft ?? 0)}</span>}
        </div>
        <div className={s.check}>
          <span className={s.cellLabel}>Last check: </span>
          {pod.lastCheck ? (
            <>
              <span className={s.num}>{pod.lastCheck.ago}</span>
              <span className={s.small}>{pod.lastCheck.result}</span>
            </>
          ) : (
            <span className={s.muted}>Not checked yet</span>
          )}
        </div>
        <div className={s.act}>
          <Link href={href} className={`${isReserved ? btn.primary : btn.secondary} ${btn.sm}`}>
            {verb}
            <span className="sr-only"> {address}</span>
          </Link>
        </div>
      </div>
      {note && (
        <p className={`${s.note} ${NOTE_TONE[key] ?? ''}`}>
          <Icon name={isReserved ? 'calendar' : key === 'suspended' || key === 'needs-attention' || key === 'not-reaching' ? 'alert' : 'info'} small />
          <span>{note}</span>
        </p>
      )}
    </article>
  );
}
