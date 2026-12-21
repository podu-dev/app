import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PageCrumb } from '@/components/dash/page-crumb';
import { StateChip } from '@/components/dash/state-chip';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import { Callout } from '@/components/ui/callout';
import { KvList } from '@/components/ui/kv-list';
import { TableBox } from '@/components/ui/table-box';
import { agoText } from '@/app/(dash)/pods/pod-summary';
import { requireAdminPage } from '@/lib/auth/require';
import { getReportDetail, type DeskDelivery, type DeskRow } from '@/lib/admin/reports';
import { routeId } from '@/lib/admin/route';
import { deskConfig } from '@/lib/desk/outbox';
import { getDeps } from '@/lib/deps';
import { adminMetadata } from '../../shell';
import { Addr, AdminPage, Panel, Section, When } from '../../ops-ui';
import { ReportActions } from '../../report-actions';
import { REASON_LABEL, REPORT_STATUS, canTakeDown } from '../labels';
import s from '../../ops.module.css';

export const dynamic = 'force-dynamic';
export const generateMetadata = adminMetadata('Report');

const DELIVERY: Record<DeskDelivery, { word: string; tone: BadgeTone }> = {
  sent: { word: 'Sent', tone: 'ok' },
  queued: { word: 'Queued', tone: 'info' },
  gave_up: { word: 'Given up', tone: 'bad' },
};
const DECISION: Record<string, string> = { taken_down: 'taken down', dismissed: 'dismissed' };
const ERROR_WORDS: Record<string, string> = { not_configured: 'intake not configured', timeout: 'timed out', network: 'network error', report_gave_up: 'the report itself was given up' };

const what = (d: DeskRow) => (d.kind === 'report' ? 'New report' : `Decision: ${DECISION[d.decision ?? ''] ?? 'unknown'}`);

function DeskTable({ rows, now }: { rows: DeskRow[]; now: Date }) {
  return (
    <TableBox label="Desk deliveries table">
      <table>
        <thead>
          <tr>
            <th scope="col">Call</th>
            <th scope="col">Delivery</th>
            <th scope="col">Tries</th>
            <th scope="col">Queued</th>
            <th scope="col">Sent or given up</th>
            <th scope="col">Next try</th>
            <th scope="col">Last error</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((d) => (
            <tr key={d.kind}>
              <td>{what(d)}</td>
              <td>
                <Badge tone={DELIVERY[d.delivery].tone} dot>
                  {DELIVERY[d.delivery].word}
                </Badge>
              </td>
              <td>{d.attempts}</td>
              <td>
                <When iso={d.queuedAt} text={agoText(d.queuedAt, now)} />
              </td>
              <td>{d.sentAt || d.gaveUpAt ? <When iso={d.sentAt ?? d.gaveUpAt} /> : <span className={s.muted}>–</span>}</td>
              <td>{d.nextAttemptAt ? <When iso={d.nextAttemptAt} /> : <span className={s.muted}>–</span>}</td>
              <td>{d.lastError ? <span className={s.mono}>{ERROR_WORDS[d.lastError] ?? d.lastError}</span> : <span className={s.muted}>–</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableBox>
  );
}

/** One abuse report: the report, the pod as it is now, Podu Desk delivery, and the decision. */
export default async function AdminReportPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: raw } = await params;
  await requireAdminPage(`/admin/reports/${encodeURIComponent(raw)}`);
  const id = routeId(raw);
  if (id === null) notFound();
  const now = new Date();
  const d = await getReportDetail(getDeps(), id, now);
  if (!d) notFound();
  const r = d.report;
  const st = REPORT_STATUS[r.status];
  const configured = deskConfig() !== null;
  return (
    <AdminPage title={`Report ${r.id}`} sub={<>About <Addr name={r.podName} />, received {agoText(r.createdAt, now)}.</>}>
      <PageCrumb label={`Report ${r.id}`} />
      <Panel id="report" title="The report" aside={<Badge tone={st.tone}>{st.word}</Badge>}>
        <div className={s.panelBody}>
          <KvList
            items={[
              { key: 'pod', label: 'Pod', value: <Addr name={r.podName} /> },
              { key: 'reason', label: 'Reason', value: REASON_LABEL[r.reason] ?? r.reason },
              { key: 'received', label: 'Received', value: <When iso={r.createdAt} /> },
              { key: 'from', label: 'Reporter’s email', value: r.reporterEmail ? <span className={s.mono}>{r.reporterEmail}</span> : <span className={s.muted}>Not given</span> },
            ]}
          />
          <div className={s.field}>
            <h3 className={s.label}>Details</h3>
            <p className={s.details}>
              {r.details}
            </p>
          </div>
          {r.status !== 'open' && (
            <KvList
              items={[
                { key: 'by', label: 'Decided by', value: r.decidedBy ?? '–' },
                { key: 'at', label: 'Decided', value: <When iso={r.resolvedAt} /> },
                { key: 'note', label: 'Note', value: r.decisionNote ?? '–' },
              ]}
            />
          )}
        </div>
        {r.status === 'open' && (
          <div className={s.panelFoot}>
            <ReportActions reportId={r.id} podName={r.podName} canTakeDown={canTakeDown(r.podStatus)} banOwner={d.pod && !d.pod.ownerBanned ? d.pod.owner : undefined} layout="panel" />
          </div>
        )}
      </Panel>

      <div className={s.grid}>
        <Panel
          id="pod"
          title="The pod now"
          aside={
            d.pod ? (
              <Link href={`/admin/pods/${encodeURIComponent(r.podName)}`} className={s.tapLink}>
                Open pod
              </Link>
            ) : (
              <Link href={`/admin/pods?q=${encodeURIComponent(r.podName)}`} className={s.tapLink}>
                Find in Pods
              </Link>
            )
          }
        >
          <div className={s.panelBody}>
            {d.pod ? (
              <KvList
                items={[
                  { key: 'state', label: 'State', value: <StateChip state={d.pod.state} /> },
                  {
                    key: 'owner',
                    label: 'Owner',
                    value: (
                      <span className={s.badges}>
                        @{d.pod.owner}
                        {d.pod.ownerBanned && <Badge tone="bad">Banned</Badge>}
                      </span>
                    ),
                  },
                  { key: 'others', label: 'Other reports', value: d.others.total === 0 ? 'None' : `${d.others.total} (${d.others.open} open)` },
                ]}
              />
            ) : (
              <p className={s.small}>No pod has this name now. You can still dismiss the report.</p>
            )}
          </div>
        </Panel>

        <Panel id="desk" title="Podu Desk">
          <div className={s.panelBody}>
            {!configured && (
              <Callout tone="warn" title="Desk intake not configured.">
                Deliveries wait here until PODU_DESK_INTAKE_URL and PODU_DESK_INTAKE_SECRET are set.
              </Callout>
            )}
            {d.desk.length === 0 ? (
              <p className={s.small}>Nothing queued for the desk. Reports made before the desk link existed are sent with their decision.</p>
            ) : (
              <p className={s.small}>
                {d.desk.some((x) => x.delivery === 'gave_up')
                  ? 'A delivery was given up after 3 days of retries. Handle this report here.'
                  : 'The sync job retries queued calls every 5 minutes.'}
              </p>
            )}
          </div>
        </Panel>
      </div>
      {d.desk.length > 0 && (
        <Section id="deliveries" title="Desk deliveries">
          <DeskTable rows={d.desk} now={now} />
        </Section>
      )}
    </AdminPage>
  );
}
