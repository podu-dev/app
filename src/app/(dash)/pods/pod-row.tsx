import Link from 'next/link';
import btn from '@/components/button.module.css';
import { StateChip } from '@/components/dash/state-chip';
import { Icon } from '@/components/ui/icon';
import { Addr } from '@/components/ui/rec-line';
import { daysLeftShort } from '@/lib/pods/lifecycle';
import type { PodSummary } from './pod-summary';
import s from './my-pods.module.css';

type Key = PodSummary['state']['key'];

/** What each state means for the owner, in a short line under its status (reserved pods get their deadline). */
function reasonFor(pod: PodSummary): React.ReactNode {
  switch (pod.state.key) {
    case 'reserved':
      return (
        <>
          Point it by <b>{pod.reserveBy}</b> or the name is released.
        </>
      );
    case 'setting-up':
      return pod.pointsAt && pod.pointsAt.host !== 'Other host' ? `Goes live once ${pod.pointsAt.host} answers for it.` : 'Goes live once your host answers for it.';
    case 'not-reaching':
      return "Your host isn't answering. Check its domain settings.";
    case 'needs-attention':
      return "We couldn't apply its DNS records. Open it to check where it points.";
    case 'suspended':
      return (
        <>
          Taken down for breaking the rules. Think it&apos;s a mistake? Write to <a href="mailto:abuse@podu.dev">abuse@podu.dev</a>.
        </>
      );
    case 'deleting':
      return 'Releasing: removing its DNS records, within a few minutes.';
    default:
      return null;
  }
}
/** The line is ink for what needs the owner, muted for normal progress. */
const LOUD: readonly Key[] = ['reserved', 'not-reaching', 'needs-attention', 'suspended'];

/**
 * One pod in My Pods: the address with where it points under it, the host, the status with a short reason, the last
 * check and the next step. The column headings are drawn once above the list and hidden from screen readers, so each
 * cell names itself.
 */
export function PodRow({ pod }: { pod: PodSummary }) {
  const href = `/pods/${pod.name}`;
  const address = `${pod.name}.podu.dev`;
  const key = pod.state.key;
  const isReserved = key === 'reserved';
  // A taken-down or releasing pod can't be changed: its page is for looking only.
  const verb = isReserved ? 'Point it' : key === 'suspended' || key === 'deleting' ? 'View' : 'Manage';
  const reason = reasonFor(pod);

  return (
    <article className={s.pod} aria-label={address}>
      <div className={s.grid}>
        <div className={s.first}>
          <h2 className={s.addrHeading}>
            <Addr name={pod.name} href={href} size="md" />
          </h2>
          <span className={s.target}>
            <Icon name="arrowRight" small className={s.arrow} />
            {pod.pointsAt ? (
              <>
                <span className="sr-only">points to </span>
                <span className={s.targetText}>{pod.pointsAt.value}</span>
              </>
            ) : (
              <span className={s.targetText}>
                {isReserved ? 'Not pointed yet' : 'Not pointed'}
                {isReserved && pod.state.daysLeft !== undefined && (
                  <>
                    {' · '}
                    <span>{daysLeftShort(pod.state.daysLeft)}</span>
                  </>
                )}
              </span>
            )}
          </span>
        </div>
        <div className={s.host}>
          <span className={s.cellLabel}>Host: </span>
          {pod.pointsAt ? <span>{pod.pointsAt.host}</span> : <span className={s.muted}><span aria-hidden="true">—</span><span className="sr-only">None yet</span></span>}
        </div>
        <div className={s.status}>
          <StateChip state={pod.state} short />
          {reason && <span className={LOUD.includes(key) ? s.why : `${s.why} ${s.muted}`}>{reason}</span>}
        </div>
        <div className={s.check}>
          <span className={s.cellLabel}>Last check: </span>
          {pod.lastCheck ? (
            <span className={s.num} title={pod.lastCheck.result}>
              {pod.lastCheck.ago}
              <span className="sr-only">, {pod.lastCheck.result.toLowerCase()}</span>
            </span>
          ) : (
            <span className={s.muted}><span aria-hidden="true">—</span><span className="sr-only">Not checked yet</span></span>
          )}
        </div>
        <div className={s.act}>
          <Link href={href} className={`${isReserved ? btn.primary : btn.secondary} ${btn.sm}`}>
            {verb}
            <span className="sr-only"> {address}</span>
          </Link>
        </div>
      </div>
    </article>
  );
}
