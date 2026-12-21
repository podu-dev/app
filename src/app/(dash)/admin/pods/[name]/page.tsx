import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PageCrumb } from '@/components/dash/page-crumb';
import { StateChip } from '@/components/dash/state-chip';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import { Callout } from '@/components/ui/callout';
import { Clamp } from '@/components/ui/clamp';
import { KvList } from '@/components/ui/kv-list';
import { MoreDetails } from '@/components/ui/more-details';
import { EmptyState } from '@/components/ui/states';
import { TableBox, tableCell } from '@/components/ui/table-box';
import { agoText } from '@/app/(dash)/pods/pod-summary';
import { HOST_LABEL } from '@/app/(dash)/pods/[name]/_components/pod-view';
import { requireAdminPage } from '@/lib/auth/require';
import { auditKind, auditText } from '@/lib/admin/audit-text';
import { getAdminPodDetail, type AdminPodDetail, type AdminRecord, type AdminRequest } from '@/lib/admin/pod-detail';
import { routeName } from '@/lib/admin/route';
import { getDeps } from '@/lib/deps';
import { daysLeftText } from '@/lib/pods/lifecycle';
import { syncLabel } from '@/lib/pods/sync-state';
import { aiFlagged, flaggedVerdict } from '@/lib/security/ai-flag';
import { REASON_LABEL, REPORT_STATUS } from '../../reports/labels';
import { adminMetaFor } from '../../shell';
import { AdminPage, Panel, Section, When, fullDay } from '../../ops-ui';
import { PodActions } from './pod-actions';
import s from '../../ops.module.css';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function generateMetadata({ params }: { params: Promise<{ name: string }> }) {
  const name = routeName((await params).name);
  return adminMetaFor(name ? `${name}.podu.dev` : 'Pod');
}

const SYNC_TONE: Record<AdminRecord['sync']['kind'], BadgeTone> = { live: 'ok', waiting: 'info', refused: 'bad', removed: 'outline' };
const syncWord = (r: AdminRecord) => (r.sync.kind === 'removed' ? 'Out of DNS (taken down)' : syncLabel(r.sync));
const REQUEST_KIND: Record<AdminRequest['kind'], string> = { ns: 'Nameservers', mx: 'Email (MX)', name: 'Name' };
const REQUEST_STATUS: Record<AdminRequest['status'], { word: string; tone: BadgeTone }> = {
  open: { word: 'Open', tone: 'info' },
  approved: { word: 'Approved', tone: 'ok' },
  rejected: { word: 'Declined', tone: 'outline' },
};

function scanText(d: AdminPodDetail, now: Date) {
  const scan = d.pod.lastScan;
  if (!scan) return <span className={s.muted}>Not scanned yet</span>;
  const words = [scan.resolves ? 'resolves' : 'does not resolve', scan.reaches === false ? 'not reaching a site' : scan.reaches ? 'reaches a site' : null, scan.safe_browsing ? 'flagged by Safe Browsing' : null]
    .filter(Boolean)
    .join(', ');
  return (
    <>
      <When iso={scan.at} text={agoText(scan.at, now)} />: {words}
    </>
  );
}

const AI_VERDICT: Record<NonNullable<AdminPodDetail['pod']['aiCheck']>['verdict'], { word: string; tone: BadgeTone }> = {
  phishing: { word: 'Phishing', tone: 'bad' },
  suspicious: { word: 'Suspicious', tone: 'warn' },
  clean: { word: 'Clean', tone: 'ok' },
  unreadable: { word: 'Could not read', tone: 'outline' },
};

/**
 * The AI page check: verdict, brand, reason and when. It only flags; nothing was changed because of it. A flag stays on
 * record under a later unreadable result ("Still flagged") until a clean one clears it.
 */
function aiCheckText(d: AdminPodDetail, now: Date) {
  const c = d.pod.aiCheck;
  if (!c) return <span className={s.muted}>Not checked</span>;
  const v = AI_VERDICT[c.verdict];
  return (
    <>
      <span className={s.badges}>
        <Badge tone={v.tone}>{v.word}</Badge>
        {aiFlagged(c) && !flaggedVerdict(c) && <Badge tone="warn">Still flagged</Badge>}
        {c.brand && <span>Brand: {c.brand}</span>}
        <When iso={c.at} text={agoText(c.at, now)} />
      </span>
      <Clamp lines={2} className={s.cellSub}>
        {c.reason}
      </Clamp>
    </>
  );
}

function pointsTo(d: AdminPodDetail): React.ReactNode {
  const root = d.pod.records['@'];
  if (d.pod.host === null || !root) return <span className={s.muted}>Not pointed yet</span>;
  const value = root.CNAME ?? root.A?.join(', ') ?? root.NS?.join(', ');
  return value ? <span className={s.mono}>{value}</span> : <span className={s.muted}>Nothing at the pod name</span>;
}

/** The four facts an admin needs at a glance: who owns it, its state, where it points, when it was claimed. */
function Facts({ d, now }: { d: AdminPodDetail; now: Date }) {
  const p = d.pod;
  return (
    <KvList
      items={[
        {
          key: 'owner',
          label: 'Owner',
          value: (
            <span className={s.badges}>
              <Link href={`/admin/users?q=${encodeURIComponent(d.owner.login)}`} className={s.cellLink}>
                @{d.owner.login}
              </Link>
              {d.owner.banned && <Badge tone="bad">Banned</Badge>}
            </span>
          ),
        },
        { key: 'state', label: 'State', value: <StateChip state={p.state} /> },
        {
          key: 'points',
          label: 'Points to',
          value: (
            <>
              {pointsTo(d)}
              {p.host && d.pod.records['@'] && <span className={s.cellSub}>{HOST_LABEL[p.host] ?? p.host}</span>}
            </>
          ),
        },
        { key: 'claimed', label: 'Claimed', value: <When iso={p.createdAt} text={agoText(p.createdAt, now)} /> },
      ]}
    />
  );
}

/** Everything else about the pod, behind More details. Rows with nothing to say are left out. */
function MoreFacts({ d, now }: { d: AdminPodDetail; now: Date }) {
  const p = d.pod;
  const reserved = p.state.key === 'reserved' && p.reservedUntil;
  const items = [
    p.pointedAt && { key: 'pointed', label: 'First pointed', value: <When iso={p.pointedAt} /> },
    reserved && {
      key: 'reserved',
      label: 'Reserved until',
      value: (
        <>
          <When iso={p.reservedUntil} text={fullDay(p.reservedUntil!)} />
          <span className={s.cellSub}>{daysLeftText(p.state.daysLeft ?? 0)}</span>
        </>
      ),
    },
    { key: 'synced', label: 'Last DNS sync', value: p.dnsSyncedAt ? <When iso={p.dnsSyncedAt} text={agoText(p.dnsSyncedAt, now)} /> : <span className={s.muted}>Not yet</span> },
    { key: 'scan', label: 'Last scan', value: scanText(d, now) },
    !(p.aiCheck && aiFlagged(p.aiCheck)) && { key: 'ai', label: 'AI page check', value: aiCheckText(d, now) },
  ].filter(Boolean) as { key: string; label: string; value: React.ReactNode }[];
  return <KvList items={items} />;
}

function RecordsTable({ d }: { d: AdminPodDetail }) {
  if (d.records.length === 0) {
    return (
      <EmptyState title="No records" icon="globe" level={3}>
        {d.pod.state.key === 'reserved' ? 'Reserved and not pointed yet.' : 'This pod has no records stored.'}
      </EmptyState>
    );
  }
  return (
    <TableBox label="Records table">
      <table>
        <thead>
          <tr>
            <th scope="col">Name</th>
            <th scope="col">Type</th>
            <th scope="col">Value</th>
            <th scope="col">In DNS</th>
          </tr>
        </thead>
        <tbody>
          {d.records.map((r, i) => (
            <tr key={`${r.type}-${r.name}-${i}`}>
              <td>
                <span className={s.mono}>{r.name}</span>
              </td>
              <td>
                <Badge tone="outline">{r.type}</Badge>
              </td>
              <td className={tableCell.wrap}>
                <span className={`${s.mono} ${s.wrapText}`}>{r.value}</span>
              </td>
              <td className={tableCell.wrap}>
                <Badge tone={SYNC_TONE[r.sync.kind]}>{syncWord(r)}</Badge>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableBox>
  );
}

function JournalTable({ d, now }: { d: AdminPodDetail; now: Date }) {
  if (d.journal.length === 0) {
    return (
      <p className={s.note}>
        {d.journaled
          ? 'No journal rows: Podu has written nothing for this pod yet, or everything was removed.'
          : 'The DNS provider in use keeps no write journal (Azure DNS until the cutover). The pod’s own state shows whether its records are in DNS.'}
      </p>
    );
  }
  return (
    <TableBox label="DNS journal table">
      <table>
        <thead>
          <tr>
            <th scope="col">Type</th>
            <th scope="col">Name</th>
            <th scope="col">Value</th>
            <th scope="col">Written</th>
          </tr>
        </thead>
        <tbody>
          {d.journal.map((j) => (
            <tr key={j.id}>
              <td>
                <Badge tone="outline">{j.type}</Badge>
              </td>
              <td>
                <span className={s.mono}>{j.name}</span>
              </td>
              <td className={tableCell.wrap}>
                <span className={`${s.mono} ${s.wrapText}`}>{j.value}</span>
              </td>
              <td>
                <When iso={j.writtenAt} text={agoText(j.writtenAt, now)} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </TableBox>
  );
}

/** Admin › Pods › one pod: the full record, DNS state and journal, reports, requests, history and the actions. */
export default async function AdminPodPage({ params }: { params: Promise<{ name: string }> }) {
  const { name: raw } = await params;
  await requireAdminPage(`/admin/pods/${encodeURIComponent(raw)}`);
  const name = routeName(raw);
  if (name === null) notFound();
  const now = new Date();
  const d = await getAdminPodDetail(getDeps(), name, now);
  if (!d) notFound();
  const p = d.pod;
  const addr = `${p.name}.podu.dev`;
  return (
    <AdminPage
      title={addr}
      sub={
        <>
          Owned by @{d.owner.login}. Claimed {agoText(p.createdAt, now)}.
        </>
      }
    >
      <PageCrumb label={addr} />
      <PodActions name={p.name} {...d.actions} />

      {p.state.key === 'reserved' && p.reservedUntil && (
        <Callout tone="info" title="Not pointed yet.">
          Released on {fullDay(p.reservedUntil)} ({daysLeftText(p.state.daysLeft ?? 0).toLowerCase()}) unless the owner points it first.
        </Callout>
      )}
      {p.status === 'suspended' && (
        <Callout
          tone="bad"
          title="Taken down."
          action={
            d.owner.banned ? (
              <Link href={`/admin/users?q=${encodeURIComponent(d.owner.login)}&filter=banned`} className={s.tapLink}>
                Open in Users
              </Link>
            ) : undefined
          }
        >
          {d.owner.banned
            ? 'Its records are out of DNS. The owner is banned: lift the ban before you can restore it. Release frees the name.'
            : 'Its records are out of DNS. Restore puts them back; Release frees the name.'}
        </Callout>
      )}
      {p.dnsError?.permanent && p.status !== 'suspended' && (
        <Callout tone="warn" title="The DNS provider refused its records.">
          The sync won’t retry this one. Fix the cause, then Re-sync.
        </Callout>
      )}

      {p.aiCheck && aiFlagged(p.aiCheck) && (
        <Callout tone={p.aiCheck.verdict === 'phishing' ? 'bad' : 'warn'} title="The AI page check flagged this pod.">
          {aiCheckText(d, now)}
        </Callout>
      )}
      {p.dnsError && !p.dnsError.permanent && p.status !== 'suspended' && (
        <Callout tone="warn" title="DNS is retrying.">
          <span className={s.mono}>{p.dnsError.text}</span>
        </Callout>
      )}

      <Panel id="facts" title="The pod">
        <div className={s.panelBody}>
          <Facts d={d} now={now} />
          <MoreDetails>
            <MoreFacts d={d} now={now} />
          </MoreDetails>
        </div>
      </Panel>

      <Section id="records" title="Records">
        <RecordsTable d={d} />
      </Section>

      {d.shared.length > 0 && (
        <Section id="shared" title="Shared verification values">
          <TableBox label="Shared verification values table">
            <table>
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col">Value</th>
                  <th scope="col">Expires</th>
                </tr>
              </thead>
              <tbody>
                {d.shared.map((v) => (
                  <tr key={v.id}>
                    <td>
                      <span className={s.mono}>{v.name}</span>
                    </td>
                    <td className={tableCell.wrap}>
                      <span className={`${s.mono} ${s.wrapText}`}>{v.value}</span>
                    </td>
                    <td>
                      <When iso={v.expiresAt} text={fullDay(v.expiresAt)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableBox>
        </Section>
      )}

      {d.journal.length > 0 && (
        <Section id="journal" title="DNS journal" aside={<Link href={`/admin/dns?q=${encodeURIComponent(p.name)}#journal`} className={s.tapLink}>Whole journal</Link>}>
          <MoreDetails summary={`Show ${d.journal.length} journal ${d.journal.length === 1 ? 'row' : 'rows'}`}>
            <JournalTable d={d} now={now} />
          </MoreDetails>
        </Section>
      )}

      {d.reports.length === 0 && d.requests.length === 0 ? (
        <p className={s.note}>No reports or requests about this name.</p>
      ) : (
        <div className={s.grid}>
          <Panel id="reports" title="Reports">
            {d.reports.length === 0 ? (
              <div className={s.panelBody}>
                <p className={s.note}>No abuse reports about this name.</p>
              </div>
            ) : (
              <ul className={s.list}>
                {d.reports.map((r) => (
                  <li key={r.id}>
                    <span className={s.grow}>
                      <Link href={`/admin/reports/${r.id}`} className={s.cellLink}>
                        Report {r.id}
                      </Link>
                      : {REASON_LABEL[r.reason] ?? r.reason} <Badge tone={REPORT_STATUS[r.status].tone}>{REPORT_STATUS[r.status].word}</Badge>
                    </span>
                    <span className={s.when}>
                      <When iso={r.createdAt} text={agoText(r.createdAt, now)} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel id="requests" title="Requests">
            {d.requests.length === 0 ? (
              <div className={s.panelBody}>
                <p className={s.note}>No name, nameserver or email requests.</p>
              </div>
            ) : (
              <ul className={s.list}>
                {d.requests.map((r) => (
                  <li key={`${r.kind}-${r.id}`}>
                    <span className={s.grow}>
                      <b>{REQUEST_KIND[r.kind]}</b> <Badge tone={REQUEST_STATUS[r.status].tone}>{REQUEST_STATUS[r.status].word}</Badge>
                      <span className={`${s.cellSub} ${s.mono}`}>{r.summary}</span>
                      {r.note && <span className={s.cellSub}>Note: {r.note}</span>}
                    </span>
                    <span className={s.when}>
                      <When iso={r.createdAt} text={agoText(r.createdAt, now)} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      )}

      <Section id="history" title="History" aside={<Link href={`/admin/audit?pod=${encodeURIComponent(p.name)}`} className={s.tapLink}>Full audit log</Link>}>
        {d.audit.length === 0 ? (
          <p className={s.note}>Nothing in the audit log for this name (it keeps 30 days).</p>
        ) : (
          <TableBox label="History table">
            <table>
              <thead>
                <tr>
                  <th scope="col">When</th>
                  <th scope="col">Who</th>
                  <th scope="col">What</th>
                </tr>
              </thead>
              <tbody>
                {d.audit.map((a) => {
                  const k = auditKind(a.action);
                  return (
                    <tr key={a.id}>
                      <td>
                        <When iso={a.at} text={agoText(a.at, now)} />
                      </td>
                      <td className={s.ownerCell}>{a.actor}</td>
                      <td className={tableCell.wrap}>
                        <span className={s.badges}>
                          <Badge tone={k.tone}>{k.word}</Badge>
                          <Clamp lines={1} className={s.wrapText}>
                            {auditText(a)}
                          </Clamp>
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </TableBox>
        )}
      </Section>
    </AdminPage>
  );
}
