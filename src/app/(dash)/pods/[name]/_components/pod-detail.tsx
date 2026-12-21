import { PageCrumb } from '@/components/dash/page-crumb';
import { StateChip } from '@/components/dash/state-chip';
import { MoreDetails } from '@/components/ui/more-details';
import { Callout } from '@/components/ui/callout';
import { Page, PageHead, Split } from '@/components/ui/page';
import { Addr } from '@/components/ui/rec-line';
import { daysLeftShort } from '@/lib/pods/lifecycle';
import type { PodDetail } from '@/lib/pods/detail';
import type { RequestAvailability } from '@/lib/requests/availability';
import { syncLabel } from '@/lib/pods/sync-state';
import { txtPreset } from '@/lib/pods/txt-presets';
import { ActivityList } from './activity-list';
import { CopyButton } from './copy-button';
import { DdnsSection } from './ddns-section';
import { EmailSection } from './email-section';
import { CLAIM_HOSTS } from './hosts';
import { NsSection } from './ns-section';
import { Overview } from './overview';
import { PanelBody, PodPanel } from './pod-panel';
import { claimedOn, fullTxtName, HOST_LABEL } from './pod-view';
import btn from '@/components/button.module.css';
import { Icon } from '@/components/ui/icon';
import { PointSection } from './point-section';
import { PublicRecord } from './public-record';
import { RecordsSection, type RecordItem } from './records-section';
import { ReleasePod } from './release-pod';
import { mxDetail, type RequestEntry } from './request-history';
import { SharedVerification } from './shared-verification';
import { TxtAdder } from './txt-adder';
import { LAUNCH_DATE_TEXT } from '@/lib/launch';
import s from './pod.module.css';

export type SectionId = 'overview' | 'point' | 'records' | 'email' | 'nameservers' | 'verification' | 'activity' | 'public' | 'danger';
/** Section names: the public guides quote them, so they change only together with the guides. */
export const SECTION_TITLE: Record<SectionId, string> = {
  overview: 'Overview',
  point: 'Point it',
  records: 'DNS records',
  email: 'Email',
  nameservers: 'Nameservers',
  verification: 'Verification',
  activity: 'Activity',
  public: 'Public record',
  danger: 'Danger zone',
};

/**
 * Which sections a pod's page has. A taken-down pod is read-only (overview, activity, public record); a pod being
 * released shows only its status and activity. Every other state gets the whole domain-management page.
 */
export function sectionsFor(key: PodDetail['pod']['state']['key']): SectionId[] {
  if (key === 'suspended') return ['overview', 'activity', 'public'];
  if (key === 'deleting') return ['overview', 'activity'];
  return ['overview', 'point', 'records', 'email', 'nameservers', 'verification', 'activity', 'public', 'danger'];
}

const requestEntries = <T extends { status: RequestEntry['status']; createdAt: string; decidedAt: string | null; decisionNote: string | null }>(
  rows: T[],
  detail: (r: T) => string,
): RequestEntry[] => rows.map((r) => ({ status: r.status, createdAt: r.createdAt, decidedAt: r.decidedAt, decisionNote: r.decisionNote, detail: detail(r) }));

const capital = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

/** A side section: a panel of its own. */
function SideSection({ id, children }: { id: SectionId; panel?: boolean; children: React.ReactNode }) {
  return (
    <PodPanel id={id} title={SECTION_TITLE[id]}>
      {children}
    </PodPanel>
  );
}

/**
 * One pod's page: the address as the heading with its state, pointing clock and Copy;
 * a jump list of the sections; Overview and Point it across the page; then DNS records, Email, Nameservers and
 * Verification beside Activity and the Public record; the Danger zone last. Every section has an id for deep links
 * (/pods/<name>#records). All data comes from the server; the client parts are the forms. The chrome's breadcrumb
 * names the pod (PageCrumb), so the page has no breadcrumb of its own. `login` is the user's GitHub login, which
 * GitHub Pages names its TXT record after ('' without a linked GitHub account). `availability` says whether this user
 * can send email (MX) and NS requests now (early access, banned); when not, those sections show why instead of a button.
 */
export function PodDetailView({
  detail,
  login,
  now,
  siteUrl,
  availability,
  dashHost = 'dash.podu.dev',
}: {
  detail: PodDetail;
  login: string;
  now: Date;
  siteUrl: string;
  availability: { mx: RequestAvailability; ns: RequestAvailability };
  /** The dashboard's host name, for the router settings of automatic IP updates. */
  dashHost?: string;
}) {
  const { pod } = detail;
  const key = pod.state.key;
  const reserved = key === 'reserved';
  const delegated = pod.host === 'ns';
  const sections = sectionsFor(key);
  const readOnly = key === 'suspended' || key === 'deleting';
  const has = (id: SectionId) => sections.includes(id);
  const patchPod = { name: pod.name, host: pod.host, records: pod.records, txt: pod.txt, status: pod.status };
  const records: RecordItem[] = detail.records.map((r) => ({ name: r.name, type: r.type, value: r.value, syncKind: r.sync.kind, syncText: syncLabel(r.sync) }));
  const hostVerify = CLAIM_HOSTS.find((h) => h.id === pod.host)?.verify;
  const verifyTxt = pod.txt.filter((t) => t.preset && txtPreset(t.preset)?.group === 'verify');
  // The API takes a `_vercel` value for any pointed or reserved pod, but it is mostly for Vercel: up front for a Vercel
  // or reserved pod (or while it has values), otherwise tucked under "Other hosts".
  const vercelUpFront = pod.host === 'vercel' || reserved || pod.sharedTxt.length > 0;
  const at = pod.records['@'] ?? {};
  const address = `${pod.name}.podu.dev`;
  // Email and Nameservers collapse to one line while their requests are closed (early access) and nothing was asked.
  const mxLater = availability.mx.kind === 'prelaunch' && detail.mx.length === 0 && !at.MX?.length;
  const nsLater = availability.ns.kind === 'prelaunch' && detail.ns.length === 0 && !delegated;
  const clock = reserved
    ? `${capital(daysLeftShort(pod.state.daysLeft ?? 0))} · Point it by ${pod.reservedUntil ? claimedOn(pod.reservedUntil) : 'soon'}. Claimed ${claimedOn(pod.createdAt)}.`
    : [`Claimed ${claimedOn(pod.createdAt)}`, pod.host ? (HOST_LABEL[pod.host] ?? null) : null].filter(Boolean).join(' · ');
  const target = at.CNAME ?? at.A?.[0] ?? at.NS?.[0] ?? null;

  const activity = (
    <SideSection id="activity" panel={readOnly}>
      <ActivityList items={detail.activity} />
    </SideSection>
  );
  const publicRecord = has('public') && (
    <SideSection id="public" panel={readOnly}>
      <PublicRecord pod={detail.publicPod} record={detail.publicRecord} owner={detail.owner} />
    </SideSection>
  );

  return (
    <Page>
      <PageCrumb label={address} />
      <PageHead
        title={<Addr name={pod.name} size="lg" />}
        actions={
          <>
            <CopyButton text={address} label="Copy address" />
            {!reserved && !readOnly && target && (
              <a href={`https://${address}`} target="_blank" rel="noopener noreferrer" className={btn.secondary}>
                <Icon name="openSite" small />
                Open site
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            )}
          </>
        }
      >
        <div className={s.headLine}>
          <StateChip state={pod.state} short />
          <span className={s.small}>{clock}</span>
        </div>
      </PageHead>

      {key === 'suspended' && (
        <div role="note">
          <Callout tone="bad" title="This pod was taken down for breaking the rules.">
            <span>
              Its records are out of DNS and you can&apos;t change or release it. If you think this is a mistake, write to{' '}
              <a href="mailto:abuse@podu.dev">abuse@podu.dev</a>.
            </span>
          </Callout>
        </div>
      )}
      {key === 'deleting' && (
        <div role="note">
          <Callout title="Releasing…">We&apos;re removing its DNS records. This finishes within a few minutes, then the name is free for anyone.</Callout>
        </div>
      )}

      {readOnly ? (
        <>
          <Overview pod={pod} now={now} readOnly />
          {activity}
          {publicRecord}
        </>
      ) : (
        <>
          {reserved ? (
            <PodPanel id="point" title="Point it" intro="Pick where your project lives. We create the record; it goes live in about a minute." strong raw>
              <PointSection pod={patchPod} login={login} siteUrl={siteUrl} reserved />
            </PodPanel>
          ) : (
            <Overview
              pod={pod}
              now={now}
              readOnly={false}
              point={
                <>
                  <PointSection pod={patchPod} login={login} siteUrl={siteUrl} reserved={false} />
                  {pod.host === 'server' && (
                    <PanelBody>
                      <DdnsSection name={pod.name} aCount={at.A?.length ?? 0} status={detail.ddns} dashHost={dashHost} />
                    </PanelBody>
                  )}
                </>
              }
            />
          )}

          <Split
            asideLabel="Activity and public record"
            aside={
              <>
                {activity}
                {publicRecord}
              </>
            }
          >
            <RecordsSection
              pod={patchPod}
              login={login}
              records={records}
              shared={pod.sharedTxt}
              ttlSeconds={detail.ttlSeconds}
              unpointed={reserved}
              initialPreset={hostVerify}
            />
            {/* Closed for now (early access) and nothing asked yet: one short panel for both, the details on request. */}
            {mxLater && nsLater ? (
              <PodPanel
                id="email"
                title="Email and nameservers"
                intro={
                  <span id="nameservers" className={s.anchor}>
                    Email (MX) and nameserver (NS) requests open on {LAUNCH_DATE_TEXT}.
                  </span>
                }
              >
                <MoreDetails summary="Read more">
                  <EmailSection pod={patchPod} login={login} requests={[]} availability={availability.mx} />
                  <NsSection name={pod.name} delegated={false} nameservers={[]} requests={[]} availability={availability.ns} />
                </MoreDetails>
              </PodPanel>
            ) : (
              <>
                <PodPanel id="email" title="Email" intro={mxLater ? availability.mx.kind !== 'open' && availability.mx.reason : undefined}>
                  {mxLater ? (
                    <MoreDetails summary="Read more">
                      <EmailSection pod={patchPod} login={login} requests={[]} availability={availability.mx} />
                    </MoreDetails>
                  ) : (
                    <EmailSection pod={patchPod} login={login} requests={requestEntries(detail.mx, mxDetail)} availability={availability.mx} />
                  )}
                </PodPanel>
                <PodPanel id="nameservers" title="Nameservers" intro={nsLater ? availability.ns.kind !== 'open' && availability.ns.reason : undefined}>
                  {nsLater ? (
                    <MoreDetails summary="Read more">
                      <NsSection name={pod.name} delegated={false} nameservers={[]} requests={[]} availability={availability.ns} />
                    </MoreDetails>
                  ) : (
                    <NsSection name={pod.name} delegated={delegated} nameservers={at.NS ?? []} requests={requestEntries(detail.ns, (r) => r.nameservers.join(', '))}
                      availability={availability.ns}
                    />
                  )}
                </PodPanel>
              </>
            )}
            <PodPanel
              id="verification"
              title="Verification"
              intro="Some hosts ask for a TXT record to prove this address is yours."
            >
              {delegated ? (
                <Callout>This pod uses its own nameservers: add verification records at your DNS provider.</Callout>
              ) : (
                <>
                  {verifyTxt.length > 0 && (
                    <ul className={s.list} aria-label="Verification records">
                      {verifyTxt.map((t) => (
                        <li key={`${t.name}-${t.value}`} className={s.item}>
                          <span className={s.itemText}>
                            <b className={s.ink}>{txtPreset(t.preset!)?.title}</b>
                            <span className={s.itemValue}>
                              {fullTxtName(t.name, pod.name)} · {t.value}
                            </span>
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                  <TxtAdder pod={patchPod} login={login} label="Add a verification record" initial={hostVerify} noShared />
                  {vercelUpFront ? (
                    <SharedVerification name={pod.name} entries={pod.sharedTxt} />
                  ) : (
                    <details className={s.details}>
                      <summary>Other hosts</summary>
                      <SharedVerification name={pod.name} entries={pod.sharedTxt} />
                    </details>
                  )}
                </>
              )}
            </PodPanel>
          </Split>

          <ReleasePod name={pod.name} />
        </>
      )}
    </Page>
  );
}
