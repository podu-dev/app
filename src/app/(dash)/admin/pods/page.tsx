import Link from 'next/link';
import btn from '@/components/button.module.css';
import { StateChip } from '@/components/dash/state-chip';
import { Badge } from '@/components/ui/badge';
import { Callout } from '@/components/ui/callout';
import { EmptyState } from '@/components/ui/states';
import { Tabs } from '@/components/ui/tabs';
import { Pager, SortHeader, TableBox, type SortDirection } from '@/components/ui/table-box';
import { SearchField, SelectField, Toolbar } from '@/components/ui/toolbar';
import { pathWithQuery, requireAdminPage } from '@/lib/auth/require';
import { listPodsPage, podQuery, type AdminPodRow, type PodFilter, type PodQuery, type PodSort } from '@/lib/admin/pod-list';
import { getDeps } from '@/lib/deps';
import { daysLeftShort } from '@/lib/pods/lifecycle';
import { NAME_RE } from '@/lib/pods/policy';
import { adminMetadata, param, query, type SearchParams } from '../shell';
import { Addr, AdminPage, When, dayText } from '../ops-ui';
import s from '../ops.module.css';

export const dynamic = 'force-dynamic';
export const generateMetadata = adminMetadata('Pods');

const STATE_TABS: { value: PodFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'live', label: 'Live' },
  { value: 'reserved', label: 'Reserved' },
  { value: 'setting-up', label: 'Setting up' },
  { value: 'not-reaching', label: 'Not reaching site' },
  { value: 'needs-attention', label: 'Needs attention' },
  { value: 'suspended', label: 'Taken down' },
  { value: 'deleting', label: 'Releasing' },
];
const SORT_OPTIONS: { value: string; label: string }[] = [
  { value: 'claimed-desc', label: 'Newest first' },
  { value: 'claimed-asc', label: 'Oldest first' },
  { value: 'release-asc', label: 'Release date' },
  { value: 'name-asc', label: 'Name A–Z' },
];

const href = (q: PodQuery, over: Partial<PodQuery> = {}) => {
  const v = { ...q, ...over };
  const fallbackDir = v.sort === 'claimed' ? 'desc' : 'asc';
  return query('/admin/pods', {
    q: v.q || undefined,
    state: v.state === 'all' ? undefined : v.state,
    sort: v.sort === 'claimed' ? undefined : v.sort,
    dir: v.dir === fallbackDir ? undefined : v.dir,
    page: v.page === 1 ? undefined : v.page,
  });
};

function sortProps(q: PodQuery, col: PodSort): { direction?: SortDirection; href: string } {
  const on = q.sort === col;
  const next = on ? (q.dir === 'asc' ? 'desc' : 'asc') : col === 'claimed' ? 'desc' : 'asc';
  return { direction: on ? (q.dir === 'asc' ? 'ascending' : 'descending') : undefined, href: href(q, { sort: col, dir: next, page: 1 }) };
}

/** Where it points, as a quiet line under the name; nothing when it points nowhere (the status says why). */
function PointsTo({ p }: { p: AdminPodRow }) {
  if (p.status === 'suspended' || !p.pointsAt) return null;
  const prefix = p.pointsAt.type === 'NS' ? 'Nameservers: ' : '';
  const shown = shortTarget(p.pointsAt.value);
  return (
    <span className={`${s.cellSub} ${s.monoSub}`} title={shown === p.pointsAt.value ? undefined : p.pointsAt.value}>
      {prefix}
      {shown}
    </span>
  );
}

/** A long target cut in the middle: "e4cc…vercel-dns-017.com". The full value is in the title and on the pod's page. */
function shortTarget(v: string): string {
  return v.length <= 26 ? v : `${v.slice(0, 4)}…${v.slice(-18)}`;
}

/** The state (short label), and for a reserved pod the days left (the release date in its title). */
function StateCell({ p, now }: { p: AdminPodRow; now: Date }) {
  const left = p.state.daysLeft;
  return (
    <>
      <StateChip state={p.state} short />
      {p.state.key === 'reserved' && p.reservedUntil && left !== undefined && (
        <span className={left <= 1 ? `${s.countdown} ${s.countdownSoon}` : s.countdown} title={`Releases ${dayText(p.reservedUntil, now)}`}>
          {daysLeftShort(left)}
        </span>
      )}
      {p.aiFlagged && p.status !== 'suspended' && (
        <>
          {' '}
          <Badge tone="warn">AI flagged</Badge>
        </>
      )}
    </>
  );
}

/** Admin › Pods: every pod, searchable, filtered by state, sorted and paged. Actions are on each pod's page. */
export default async function AdminPodsPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  await requireAdminPage(pathWithQuery('/admin/pods', sp));
  // The form's one "Sort" select sends order=<sort>-<dir>; the column headers send sort and dir.
  const order = /^([a-z]+)-(asc|desc)$/.exec(param(sp, 'order'));
  const q = podQuery({ q: param(sp, 'q'), state: param(sp, 'state'), sort: order?.[1] ?? param(sp, 'sort'), dir: order?.[2] ?? param(sp, 'dir'), page: param(sp, 'page') });
  const released = param(sp, 'released').toLowerCase();
  const now = new Date();
  const r = await listPodsPage(getDeps(), q, now);
  const from = r.total === 0 ? 0 : (r.page - 1) * r.pageSize + 1;
  const to = Math.min(r.total, r.page * r.pageSize);
  const filtered = q.q !== '' || q.state !== 'all';
  return (
    <AdminPage title="Pods" sub="Every claimed pod. Open one to manage it.">
      {NAME_RE.test(released) && (
        <Callout tone="ok" role="status" title={`${released}.podu.dev was released.`}>
          The name is free again. The audit log has your reason.
        </Callout>
      )}
      <Tabs
        label="Pod status"
        scroll
        current={q.state}
        items={STATE_TABS.map((t) => ({ key: t.value, label: t.label, href: href(q, { state: t.value, page: 1 }), count: r.counts[t.value], countLabel: r.counts[t.value] === 1 ? 'pod' : 'pods' }))}
      />
      <form method="get" action="/admin/pods" role="search" aria-label="Find pods">
        <Toolbar>
          <SearchField label="Search pod name or @owner" name="q" defaultValue={q.q} maxLength={100} />
          {q.state !== 'all' && <input type="hidden" name="state" value={q.state} />}
          <SelectField label="Sort" name="order" defaultValue={`${q.sort}-${q.dir}`} options={SORT_OPTIONS} />
          <button type="submit" className={`${btn.secondary} ${btn.sm}`}>
            Show
          </button>
          {filtered && (
            <Link href="/admin/pods" className={s.tapLink}>
              Clear
            </Link>
          )}
        </Toolbar>
      </form>
      {r.rows.length === 0 ? (
        <EmptyState title={filtered ? 'No pods match' : 'No pods yet'} icon="globe">
          {filtered ? 'Try another name or status.' : 'Pods show up here as soon as someone claims one.'}
        </EmptyState>
      ) : (
        <TableBox
          label="Pods table"
          footer={
            <Pager
              from={from}
              to={to}
              total={r.total}
              prevHref={r.page > 1 ? href(q, { page: r.page - 1 }) : undefined}
              nextHref={to < r.total ? href(q, { page: r.page + 1 }) : undefined}
            />
          }
        >
          <table>
            <thead>
              <tr>
                <SortHeader label="Pod" {...sortProps(q, 'name')} />
                <th scope="col">Owner</th>
                <th scope="col">Status</th>
                <SortHeader label="Claimed" {...sortProps(q, 'claimed')} />
              </tr>
            </thead>
            <tbody>
              {r.rows.map((p) => (
                <tr key={p.id}>
                  <td className={s.podCell}>
                    {/* The name opens the pod: one link per row, no separate View column. */}
                    <Link href={`/admin/pods/${p.name}`} className={s.rowLink}>
                      <Addr name={p.name} />
                    </Link>
                    <PointsTo p={p} />
                  </td>
                  <td className={s.ownerCell}>
                    @{p.owner}
                    {p.ownerBanned && (
                      <>
                        {' '}
                        <Badge tone="bad">Banned</Badge>
                      </>
                    )}
                  </td>
                  <td>
                    <StateCell p={p} now={now} />
                  </td>
                  <td>
                    <When iso={p.createdAt} text={dayText(p.createdAt, now)} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableBox>
      )}
      <p className={s.note}>
        Every admin action is written to the <Link href="/admin/audit">audit log</Link>. Reserved pods not pointed by their release date are freed by
        the daily release job{r.counts.reserved > 0 ? `; ${r.counts.reserved} ${r.counts.reserved === 1 ? 'is' : 'are'} reserved now` : ''}.
      </p>
    </AdminPage>
  );
}

