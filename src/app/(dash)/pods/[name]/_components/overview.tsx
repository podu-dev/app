import { Callout, type CalloutTone } from '@/components/ui/callout';
import type { MyPod } from '@/lib/pods/queries';
import { agoText } from '../../pod-summary';
import { CheckNow } from './check-now';
import { PanelBody, PodPanel } from './pod-panel';
import { claimedOn, HOST_LABEL } from './pod-view';
import s from './pod.module.css';

/** What each state asks of the owner (the same words as My Pods). */
const STATE_NOTE: Partial<Record<MyPod['state']['key'], { text: string; tone: CalloutTone }>> = {
  'setting-up': { text: 'We created the records. It goes live as soon as your host answers for this address.', tone: 'info' },
  'needs-attention': { text: "We couldn't apply this pod's DNS records. DNS records below says why; change where it points to try again.", tone: 'warn' },
  'not-reaching': { text: "Your host isn't answering for this address. Check the domain settings at your host, then use Check now.", tone: 'warn' },
};

/** The record type and host in words: "CNAME · Vercel", "A · Your own server", "NS · Own nameservers". */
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

/** The last check as a headline with a dot, and its details: "4 min ago · resolves · HTTPS"-style. */
function lastCheck(pod: MyPod, now: Date): { head: string; tone: 'ok' | 'warn' | 'none'; sub: string } {
  const c = pod.lastCheck;
  if (!c) return { head: 'Not checked yet', tone: 'none', sub: 'We check every pod about once a week.' };
  const parts = [agoText(c.at, now)];
  if (c.resolves === true) parts.push('resolves');
  if (c.resolves === false) parts.push("doesn't resolve");
  if (c.reaches === true) return { head: 'Reaches your site', tone: 'ok', sub: parts.join(' · ') };
  if (c.reaches === false) return { head: 'Not reaching your site', tone: 'warn', sub: parts.join(' · ') };
  return { head: 'Checked', tone: 'none', sub: parts.join(' · ') };
}

function httpsText(pod: MyPod): string {
  if (pod.host === 'server') return 'Your server provides it: install a certificate yourself (.dev only works over HTTPS). Podu never issues certificates.';
  if (pod.host === 'ns') return 'Your DNS provider and host provide it. Podu never issues certificates.';
  if (pod.host === 'other') return 'Your host provides the certificate. Podu never issues or stores certificates.';
  if (pod.host) return `${HOST_LABEL[pod.host] ?? 'Your host'} provides the certificate. Podu never issues or stores certificates.`;
  return 'Your host provides it once the pod points there. Podu never issues or stores certificates.';
}

/**
 * Overview: where the pod points (record and host under it), its last check, what its state asks for next, and the
 * Change where it points control (`point`, the Point it section). HTTPS shows only for your own server, where the owner
 * has to act. Open and Check now sit in the foot. The claimed date is in the page head.
 */
export function Overview({ pod, now, readOnly, point }: { pod: MyPod; now: Date; readOnly: boolean; point?: React.ReactNode }) {
  const to = target(pod);
  const note = STATE_NOTE[pod.state.key];
  const check = lastCheck(pod, now);
  const flagged = pod.lastCheck?.flagged;
  const checkable = !readOnly && to !== null;
  return (
    <PodPanel
      id="overview"
      title="Overview"
      raw
      foot={
        checkable ? (
          <>
            <a className={s.extLink} href={`https://${pod.name}.podu.dev`} target="_blank" rel="noopener noreferrer">
              Open {pod.name}.podu.dev<span aria-hidden="true"> ↗</span>
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
            <span className={s.footFill} />
            <CheckNow name={pod.name} host={pod.host} />
          </>
        ) : undefined
      }
    >
      <PanelBody>
        <dl className={s.facts}>
          <div className={s.fact}>
            <dt className={s.factLabel}>Points to</dt>
            {to ? (
              <>
                <dd className={`${s.mono} ${s.factMain}`}>{to}</dd>
                <dd className={s.factSub}>{hostText(pod)}</dd>
              </>
            ) : (
              <dd className={`${s.factMain} ${s.muted}`}>Not pointed yet</dd>
            )}
          </div>
          <div className={s.fact}>
            <dt className={s.factLabel}>Last check</dt>
            <dd className={s.factMain}>
              {check.tone !== 'none' && <span className={check.tone === 'ok' ? s.dotOk : s.dotWarn} aria-hidden="true" />}
              <b>{check.head}</b>
            </dd>
            <dd className={s.factSub}>{check.sub}</dd>
          </div>
          {pod.host === 'server' ? (
            <div className={s.fact}>
              <dt className={s.factLabel}>HTTPS</dt>
              <dd className={s.factSub}>{httpsText(pod)}</dd>
            </div>
          ) : (
            <div className={s.fact}>
              <dt className={s.factLabel}>Safety scan</dt>
              <dd className={s.factMain}>
                <b>{flagged === false ? 'Clean' : flagged === true ? 'Flagged' : 'Not scanned yet'}</b>
              </dd>
              <dd className={s.factSub}>{pod.lastCheck && flagged !== null && flagged !== undefined ? `Google Safe Browsing · ${claimedOn(pod.lastCheck.at)}` : 'Google Safe Browsing, at each check'}</dd>
            </div>
          )}
        </dl>
        {note && <Callout tone={note.tone}>{note.text}</Callout>}
      </PanelBody>
      {point && (
        <div id="point" className={`${s.anchor} ${s.pointSlot}`}>
          {point}
        </div>
      )}
    </PodPanel>
  );
}
