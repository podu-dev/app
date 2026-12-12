import { Callout, type CalloutTone } from '@/components/ui/callout';
import { KvList, type KvItem } from '@/components/ui/kv-list';
import type { MyPod } from '@/lib/pods/queries';
import { daysLeftShort } from '@/lib/pods/lifecycle';
import { agoText } from '../../pod-summary';
import { CheckNow } from './check-now';
import { PodPanel } from './pod-panel';
import { claimedOn, HOST_LABEL } from './pod-view';
import s from './pod.module.css';

const STATE_NOTE: Partial<Record<MyPod['state']['key'], { text: string; tone: CalloutTone }>> = {
  'setting-up': { text: 'We created the records. It goes live as soon as your host answers for this address.', tone: 'info' },
  'needs-attention': { text: "We couldn't apply this pod's DNS records. DNS records below says why; change where it points to try again.", tone: 'warn' },
  'not-reaching': { text: "Your host isn't answering for this address. Check the domain settings at your host, then use Check now.", tone: 'warn' },
};

function hostText(pod: MyPod): string {
  const at = pod.records['@'] ?? {};
  const host = pod.host ? (HOST_LABEL[pod.host] ?? pod.host) : '';
  if (at.CNAME) return `CNAME · ${host}`;
  if (at.A?.length) return `A · ${host}`;
  if (at.NS?.length) return 'NS · Own nameservers';
  return 'Not picked yet';
}

function target(pod: MyPod): string | null {
  const at = pod.records['@'] ?? {};
  return at.CNAME ?? (at.A?.length ? at.A.join(', ') : at.NS?.length ? at.NS.join(', ') : null);
}

function lastCheck(pod: MyPod, now: Date): string {
  const c = pod.lastCheck;
  if (!c) return 'Not checked yet. We check every pod about once a week.';
  const parts = [agoText(c.at, now)];
  if (c.resolves === true) parts.push('resolves');
  if (c.resolves === false) parts.push("doesn't resolve");
  if (c.reaches === true) parts.push('reaches your site');
  if (c.reaches === false) parts.push('not reaching your site');
  return parts.join(' · ');
}

function httpsText(pod: MyPod): string {
  if (pod.host === 'server') return 'Your server provides it: install a certificate yourself (.dev only works over HTTPS). Podu never issues certificates.';
  if (pod.host === 'ns') return 'Your DNS provider and host provide it. Podu never issues certificates.';
  if (pod.host === 'other') return 'Your host provides the certificate. Podu never issues or stores certificates.';
  if (pod.host) return `${HOST_LABEL[pod.host] ?? 'Your host'} provides the certificate. Podu never issues or stores certificates.`;
  return 'Your host provides it once the pod points there. Podu never issues or stores certificates.';
}

export function Overview({ pod, now, readOnly }: { pod: MyPod; now: Date; readOnly: boolean }) {
  const reserved = pod.state.key === 'reserved';
  const to = reserved ? null : target(pod);
  const note = STATE_NOTE[pod.state.key];
  const items: KvItem[] = [
    { key: 'to', label: 'Points to', value: to ? <span className={s.mono}>{to}</span> : <span className={s.muted}>Not pointed yet</span> },
    { key: 'host', label: 'Record and host', value: reserved ? 'Not picked yet' : hostText(pod) },
    reserved
      ? { key: 'by', label: 'Point it by', value: `${pod.reservedUntil ? claimedOn(pod.reservedUntil) : 'soon'} (${daysLeftShort(pod.state.daysLeft ?? 0)})` }
      : { key: 'check', label: 'Last check', value: lastCheck(pod, now) },
    { key: 'https', label: 'HTTPS', value: httpsText(pod) },
    { key: 'claimed', label: 'Claimed', value: claimedOn(pod.createdAt) },
  ];
  const checkable = !reserved && !readOnly && to !== null;
  return (
    <PodPanel
      id="overview"
      title="Overview"
      foot={
        checkable ? (
          <>
            <a className={s.extLink} href={`https://${pod.name}.podu.dev`} target="_blank" rel="noopener noreferrer">
              Open https://{pod.name}.podu.dev<span aria-hidden="true"> ↗</span>
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
            <CheckNow name={pod.name} host={pod.host} />
          </>
        ) : undefined
      }
    >
      <KvList items={items} />
      {reserved && (
        <p className={s.small}>
          Point it by then or the name is released and anyone can claim it. We&apos;ll email you when 7 days and 1 day are left. Checks start once it
          points somewhere.
        </p>
      )}
      {note && <Callout tone={note.tone}>{note.text}</Callout>}
    </PodPanel>
  );
}
