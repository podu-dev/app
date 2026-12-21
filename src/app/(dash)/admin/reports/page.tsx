import Link from 'next/link';
import { Clamp } from '@/components/ui/clamp';
import btn from '@/components/button.module.css';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/states';
import { Pager, SortHeader, TableBox, tableCell, type SortDirection } from '@/components/ui/table-box';
import { agoText } from '@/app/(dash)/pods/pod-summary';
import { pathWithQuery, requireAdminPage } from '@/lib/auth/require';
import { listReportsPage, reportQuery, type ReportQuery, type ReportSort } from '@/lib/admin/reports';
import { getDeps } from '@/lib/deps';
import { adminMetadata, param, query, type SearchParams } from '../shell';
import { Addr, AdminPage, When } from '../ops-ui';
import { REASON_LABEL, REPORT_STATUS, podLine } from './labels';
import s from '../ops.module.css';

export const dynamic = 'force-dynamic';
export const generateMetadata = adminMetadata('Reports');

const TABS = [
  { id: 'open', label: 'Open' },
  { id: 'actioned', label: 'Taken down' },
  { id: 'dismissed', label: 'Dismissed' },
  { id: 'all', label: 'All' },
] as const;

const href = (q: ReportQuery, over: Partial<ReportQuery> = {}) => {
  const v = { ...q, ...over };
  return query('/admin/reports', {
    status: v.status === 'open' ? undefined : v.status,
    sort: v.sort === 'received' ? undefined : v.sort,
    dir: v.dir === 'desc' ? undefined : v.dir,
    page: v.page === 1 ? undefined : v.page,
  });
};

/** A sort link: the current column flips direction; another column starts descending for time, ascending for names. */
function sortProps(q: ReportQuery, col: ReportSort): { direction?: SortDirection; href: string } {
  const on = q.sort === col;
  const next = on ? (q.dir === 'asc' ? 'desc' : 'asc') : col === 'pod' ? 'asc' : 'desc';
  return { direction: on ? (q.dir === 'asc' ? 'ascending' : 'descending') : undefined, href: href(q, { sort: col, dir: next, page: 1 }) };
}

/** Admin › Reports: every abuse report by status, sortable and paged. Decisions are made on each report's page. */
export default async function AdminReportsPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  await requireAdminPage(pathWithQuery('/admin/reports', sp));
  const q = reportQuery({ status: param(sp, 'status'), sort: param(sp, 'sort'), dir: param(sp, 'dir'), page: param(sp, 'page') });
  const now = new Date();
  const r = await listReportsPage(getDeps(), q);
  const from = r.total === 0 ? 0 : (r.page - 1) * r.pageSize + 1;
  const to = Math.min(r.total, r.page * r.pageSize);
  const count = (id: (typeof TABS)[number]['id']) => (id === 'all' ? r.counts.open + r.counts.actioned + r.counts.dismissed : r.counts[id]);
  return (
    <AdminPage title="Reports" sub="Abuse reports from the public form. Each one also goes to Podu Desk. Taking a pod down removes its DNS records and emails the owner.">
      <nav className={s.tabs} aria-label="Report status">
        {TABS.map((t) => (
          <Link key={t.id} href={href(q, { status: t.id, page: 1 })} className={s.tab} aria-current={q.status === t.id ? 'page' : undefined}>
            {t.label} <span className={s.tabCount}>{count(t.id)}</span>
          </Link>
        ))}
      </nav>
      {r.rows.length === 0 ? (
        <EmptyState title={q.status === 'open' ? 'No open reports' : 'No reports here'} icon="flag">
          {q.status === 'open' ? 'New reports from the form show up here and on Overview.' : 'Try another tab.'}
        </EmptyState>
      ) : (
        <TableBox
          label="Reports"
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
                <SortHeader label="Pod" {...sortProps(q, 'pod')} />
                <th scope="col">Report</th>
                <th scope="col">Owner</th>
                <th scope="col">Status</th>
                <SortHeader label="Received" {...sortProps(q, 'received')} />
                <th scope="col" className={tableCell.r}>
                  <span className="sr-only">Open</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {r.rows.map((rep) => (
                <tr key={rep.id}>
                  <td className={s.podCell}>
                    <Addr name={rep.podName} />
                    <span className={s.cellSub}>{podLine(rep.podStatus)}</span>
                  </td>
                  <td className={tableCell.wrap}>
                    <b>{REASON_LABEL[rep.reason] ?? rep.reason}</b>
                    <Clamp lines={1} className={`${s.cellSub} ${s.wrapText}`}>
                      {rep.details}
                    </Clamp>
                  </td>
                  <td className={s.ownerCell}>{rep.owner ? `@${rep.owner}` : <span className={s.muted}>–</span>}</td>
                  <td>
                    <Badge tone={REPORT_STATUS[rep.status].tone}>{REPORT_STATUS[rep.status].word}</Badge>
                  </td>
                  <td>
                    <When iso={rep.createdAt} text={agoText(rep.createdAt, now)} />
                  </td>
                  <td className={tableCell.r}>
                    <Link href={`/admin/reports/${rep.id}`} className={`${btn.secondary} ${btn.sm}`} aria-label={`${rep.status === 'open' ? 'Review' : 'View'} report ${rep.id} about ${rep.podName}.podu.dev`}>
                      {rep.status === 'open' ? 'Review' : 'View'}
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableBox>
      )}
    </AdminPage>
  );
}
