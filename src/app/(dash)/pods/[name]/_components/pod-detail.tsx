import { PageCrumb } from '@/components/dash/page-crumb';
import { StateChip } from '@/components/dash/state-chip';
import { Callout } from '@/components/ui/callout';
import { Page, PageHead, pageCss, Split } from '@/components/ui/page';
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
import { claimedOn, fullTxtName } from './pod-view';
import { PointSection } from './point-section';
import { PublicRecord } from './public-record';
import { RecordsSection, type RecordItem } from './records-section';
import { ReleasePod } from './release-pod';
import { mxDetail, type RequestEntry } from './request-history';
import { SharedVerification } from './shared-verification';
import { TxtAdder } from './txt-adder';
import s from './pod.module.css';

export type SectionId = 'overview' | 'point' | 'records' | 'email' | 'nameservers' | 'verification' | 'activity' | 'public' | 'danger';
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

function SideSection({ id, panel, children }: { id: SectionId; panel: boolean; children: React.ReactNode }) {
  if (panel)
    return (
      <PodPanel id={id} title={SECTION_TITLE[id]}>
        {children}
      </PodPanel>
    );
  return (
    <section id={id} aria-labelledby={`${id}-title`} className={`${pageCss.section} ${s.anchor}`}>
      <h2 id={`${id}-title`} className={pageCss.sectionTitle}>
        {SECTION_TITLE[id]}
      </h2>
      {children}
    </section>
  );
}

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
  const vercelUpFront = pod.host === 'vercel' || reserved || pod.sharedTxt.length > 0;
  const at = pod.records['@'] ?? {};
  const address = `${pod.name}.podu.dev`;
  const clock = reserved
    ? `${capital(daysLeftShort(pod.state.daysLeft ?? 0))} · Point it by ${pod.reservedUntil ? claimedOn(pod.reservedUntil) : 'soon'}. Claimed ${claimedOn(pod.createdAt)}.`
    : `Claimed ${claimedOn(pod.createdAt)}.`;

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
      <PageHead title={<Addr name={pod.name} size="lg" />} actions={<CopyButton text={address} label="Copy address" />}>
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

      <nav aria-label="Sections of this page" className={s.jump}>
        <ul className={s.jumpList}>
          {sections.map((id) => (
            <li key={id}>
              <a href={`#${id}`} className={id === 'danger' ? `${s.jumpLink} ${s.jumpDanger}` : s.jumpLink}>
                {SECTION_TITLE[id]}
              </a>
            </li>
          ))}
        </ul>
      </nav>

      <Overview pod={pod} now={now} readOnly={readOnly} />

      {readOnly ? (
        <>
          {activity}
          {publicRecord}
        </>
      ) : (
        <>
          <PodPanel
            id="point"
            title="Point it"
            intro={reserved ? 'Pick where your project lives. We create the record; it goes live in about a minute.' : 'Where this pod points, and how to change it.'}
            strong={reserved}
            raw
          >
            <PointSection pod={patchPod} login={login} siteUrl={siteUrl} reserved={reserved} />
            {pod.host === 'server' && !reserved && (
              <PanelBody>
                <DdnsSection name={pod.name} aCount={at.A?.length ?? 0} status={detail.ddns} dashHost={dashHost} />
              </PanelBody>
            )}
          </PodPanel>

          <Split
            asideLabel="Activity and public record"
            aside={
              <>
                {activity}
                <hr className={pageCss.rule} />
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
            <PodPanel id="email" title="Email">
              <EmailSection pod={patchPod} login={login} requests={requestEntries(detail.mx, mxDetail)} availability={availability.mx} />
            </PodPanel>
            <PodPanel id="nameservers" title="Nameservers">
              <NsSection name={pod.name} delegated={delegated} nameservers={at.NS ?? []} requests={requestEntries(detail.ns, (r) => r.nameservers.join(', '))}
                availability={availability.ns}
              />
            </PodPanel>
            <PodPanel
              id="verification"
              title="Verification"
              intro="Hosts check a TXT record before they serve your site on this address. Pick what it is for and paste the value they show."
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

          <hr className={pageCss.rule} />
          <ReleasePod name={pod.name} />
        </>
      )}
    </Page>
  );
}
