import Link from 'next/link';
import { Badge } from '@/components/ui/badge';
import { Icon } from '@/components/ui/icon';
import { KvList, type KvItem } from '@/components/ui/kv-list';
import { EmptyState } from '@/components/ui/states';
import { agoText } from '@/app/(dash)/pods/pod-summary';
import { pathWithQuery, requireAdminPage } from '@/lib/auth/require';
import { KIND_LABEL, decisionUrl, loadQueue, openCounts, queueItems, queueView, reservedReasons, type QueueItem, type QueueView } from '@/lib/admin/queue';
import { getDeps } from '@/lib/deps';
import { mxValue } from '@/lib/pods/records';
import { REQUEST_REFUSAL_PRESETS } from '@/lib/requests/constants';
import { adminMetadata, param, type SearchParams } from '../shell';
import { Addr, AdminPage, When, stamp } from '../ops-ui';
import { QueueDecision } from './decision';
import s from '../ops.module.css';

export const dynamic = 'force-dynamic';
// Each open NS request's nameservers are looked up over DNS-over-HTTPS (5 s timeout each, in parallel).
export const maxDuration = 30;
export const generateMetadata = adminMetadata('Requests');

const TABS: { id: QueueView; label: string }[] = [
  { id: 'all', label: 'All open' },
  { id: 'mx', label: 'Email (MX)' },
  { id: 'ns', label: 'Nameservers (NS)' },
  { id: 'name', label: 'Reserved names' },
  { id: 'decided', label: 'Decided' },
];

const tabHref = (v: QueueView) => (v === 'all' ? '/admin/queue' : `/admin/queue?type=${v}`);
const DAY = 86_400_000;

function Check({ ok, children }: { ok: boolean | null; children: React.ReactNode }) {
  return (
    <Badge tone={ok === null ? 'outline' : ok ? 'ok' : 'warn'}>
      {ok !== null && <Icon name={ok ? 'check' : 'alert'} small />}
      {children}
    </Badge>
  );
}

function facts(i: QueueItem, because: Map<string, string>): { kv: KvItem[]; code?: string; checks: React.ReactNode[] } {
  const from: KvItem = { key: 'from', label: 'From', value: `@${i.requester}` };
  const reason: KvItem = { key: 'reason', label: 'Reason given', value: <span className={s.wrapText}>{i.reason}</span> };
  if (i.kind === 'mx') {
    const r = i.mx;
    return {
      kv: [from, { key: 'provider', label: 'Provider', value: r.provider }, reason],
      code: r.mailServers.map((m) => `MX  ${mxValue(m)}`).join('\n'),
      checks: [
        <Check key="a" ok={r.podOnA}>
          {r.podOnA ? `Pod on A records (${r.podTarget.join(', ')})` : 'Pod not on A records'}
        </Check>,
        <Check key="age" ok={null}>{`Account ${r.accountAgeDays} days old`}</Check>,
      ],
    };
  }
  if (i.kind === 'ns') {
    const r = i.ns;
    return {
      kv: [from, reason],
      code: r.nameservers.map((n) => `NS  ${n.host}`).join('\n'),
      checks: [
        ...r.nameservers.map((n) => (
          <Check key={n.host} ok={n.resolves}>
            {n.resolves === null ? `${n.host} not checked` : n.resolves ? `${n.host} resolves` : `${n.host} does not resolve`}
          </Check>
        )),
        <Check key="age" ok={null}>{`Account ${r.accountAgeDays} days old`}</Check>,
      ],
    };
  }
  const r = i.name;
  return {
    kv: [from, { key: 'because', label: 'Reserved because', value: because.get(r.name) ?? '–' }, reason],
    checks: [
      <Check key="ban" ok={!r.banned}>{r.banned ? 'Requester is banned' : 'Requester not banned'}</Check>,
      <Check key="lim" ok={r.podsUsed < r.podLimit}>{`${r.podsUsed} of ${r.podLimit} pods used`}</Check>,
      <Check key="age" ok={r.accountAgeDays >= 30}>{`Account ${r.accountAgeDays} days old`}</Check>,
    ],
  };
}

function Request({ i, because, now }: { i: QueueItem; because: Map<string, string>; now: Date }) {
  const f = facts(i, because);
  const hid = `q-${i.key}`;
  const subject = `${KIND_LABEL[i.kind].toLowerCase()} request for ${i.pod}.podu.dev`;
  const decided = i.status !== 'open';
  return (
    <article className={s.panel} aria-labelledby={hid}>
      <div className={s.panelHead}>
        <div className={s.badges}>
          <h2 id={hid} className={s.h3}>
            <Addr name={i.pod} md />
            <span className="sr-only">, {KIND_LABEL[i.kind]}</span>
          </h2>
          <Badge tone="outline">{KIND_LABEL[i.kind]}</Badge>
          {decided && <Badge tone={i.status === 'approved' ? 'ok' : 'bad'}>{i.status === 'approved' ? 'Approved' : 'Rejected'}</Badge>}
        </div>
        <span className={s.small}>
          <When iso={i.createdAt} text={now.getTime() - Date.parse(i.createdAt) < DAY ? agoText(i.createdAt, now) : stamp(i.createdAt)} />
        </span>
      </div>
      <div className={s.panelBody}>
        <KvList items={f.kv} className={s.kvRows} />
        {f.code && (
          // Scrolls sideways on a phone: focusable so a keyboard can scroll it (axe scrollable-region-focusable).
          <pre className={s.code} tabIndex={0} role="region" aria-label={`Requested ${i.kind === 'mx' ? 'MX' : 'NS'} records for ${i.pod}.podu.dev`}>
            {f.code}
          </pre>
        )}
        <div className={s.badges}>{f.checks}</div>
        {decided && (
          <KvList
            className={s.kvRows}
            items={[
              { key: 'by', label: 'Decided by', value: i.decidedBy ?? '–' },
              { key: 'at', label: 'Decided', value: <When iso={i.decidedAt} /> },
              { key: 'note', label: 'Note', value: i.decisionNote ?? '–' },
            ]}
          />
        )}
      </div>
      {!decided && (
        <QueueDecision
          approveUrl={decisionUrl(i.kind, i.id, 'approve')}
          rejectUrl={decisionUrl(i.kind, i.id, 'reject')}
          approveLabel={i.kind === 'name' ? 'Approve for this user' : 'Approve'}
          subject={subject}
          reader={i.kind === 'name' ? 'requester' : 'owner'}
          presets={i.kind === 'name' ? [] : REQUEST_REFUSAL_PRESETS}
        />
      )}
    </article>
  );
}

const SUB: Record<QueueView, string> = {
  all: 'Approve or reject. A rejection needs a note; it goes to the person who asked, by email. Approve NS and MX unless the pod name is tied to a well-known brand or trademark.',
  mx: 'Approving puts these MX records next to the pod’s A records and applies them at once. Check the provider and the mail servers by hand.',
  ns: 'Approving replaces the pod’s records with these nameservers and applies them at once.',
  name: 'Approving creates the pod for the requester, reserved for 14 days to point it. Their ban, account age and pod limit are checked again first.',
  decided: 'Recent decisions, newest first. Decided requests are deleted after 30 days.',
};

/** Admin › Requests: open NS, MX and name requests in one queue. */
export default async function AdminQueuePage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  await requireAdminPage(pathWithQuery('/admin/queue', sp));
  const view = queueView(param(sp, 'type'));
  const deps = getDeps();
  const all = await loadQueue(deps);
  const items = queueItems(all, view);
  const counts = openCounts(all);
  const because = await reservedReasons(deps, items.filter((i) => i.kind === 'name').map((i) => i.pod));
  const now = new Date();
  const count = (v: QueueView) => (v === 'decided' ? null : counts[v]);
  return (
    <AdminPage title="Requests" sub={SUB[view]}>
      <nav className={s.tabs} aria-label="Request type">
        {TABS.map((t) => (
          <Link key={t.id} href={tabHref(t.id)} className={s.tab} aria-current={view === t.id ? 'page' : undefined}>
            {t.label}
            {count(t.id) !== null && <span className={s.tabCount}>{count(t.id)}</span>}
          </Link>
        ))}
      </nav>
      {items.length === 0 ? (
        <EmptyState title={view === 'decided' ? 'Nothing decided yet' : 'Nothing waiting'} icon="inbox">
          {view === 'decided' ? 'Approved and rejected requests show up here.' : 'New NS, MX and name requests show up here and on Overview.'}
        </EmptyState>
      ) : (
        items.map((i) => <Request key={i.key} i={i} because={because} now={now} />)
      )}
    </AdminPage>
  );
}
