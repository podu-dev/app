import Link from 'next/link';
import { Clamp } from '@/components/ui/clamp';
import { MoreDetails } from '@/components/ui/more-details';
import btn from '@/components/button.module.css';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/states';
import { Pager, TableBox, tableCell } from '@/components/ui/table-box';
import { SearchField, SelectField, Toolbar } from '@/components/ui/toolbar';
import { pathWithQuery, requireAdminPage } from '@/lib/auth/require';
import { auditQuery, listAuditPage, type AuditQuery } from '@/lib/admin/audit';
import { AUDIT_GROUPS, auditKind, auditTarget, auditText } from '@/lib/admin/audit-text';
import { getDeps } from '@/lib/deps';
import { adminMetadata, param, query, type SearchParams } from '../shell';
import { Addr, AdminPage, DateField, When, stamp } from '../ops-ui';
import s from '../ops.module.css';

export const dynamic = 'force-dynamic';
export const generateMetadata = adminMetadata('Audit log');

const GROUP_OPTIONS = [{ value: 'all', label: 'All kinds' }, ...AUDIT_GROUPS.map((g) => ({ value: g.id, label: g.label }))];

const href = (q: AuditQuery, page: number) =>
  query('/admin/audit', { actor: q.actor, group: q.group === 'all' ? undefined : q.group, pod: q.pod, from: q.from, to: q.to, page: page === 1 ? undefined : page });

/** "22 Nov 14:05" in UTC, from the full stamp. */
const short = (iso: string) => stamp(iso).replace(/ \d{4},/, '').replace(' UTC', '');

/** Admin › Audit log: who did what to which pod or user, in plain words, filtered and paged. */
export default async function AdminAuditPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  await requireAdminPage(pathWithQuery('/admin/audit', sp));
  const q = auditQuery({ actor: param(sp, 'actor'), group: param(sp, 'group'), pod: param(sp, 'pod'), from: param(sp, 'from'), to: param(sp, 'to'), page: param(sp, 'page') });
  const r = await listAuditPage(getDeps(), q);
  const from = r.total === 0 ? 0 : (r.page - 1) * r.pageSize + 1;
  const to = Math.min(r.total, r.page * r.pageSize);
  const filtered = !!(q.actor || q.group !== 'all' || q.pod || q.from || q.to);
  return (
    <AdminPage title="Audit log" sub="Every admin action, claim, DNS change and email event, newest first. Kept for 30 days. Times are UTC.">
      <form method="get" action="/admin/audit" role="search" aria-label="Filter the audit log">
        <Toolbar>
          <SearchField label="Pod name" placeholder="Pod name" name="pod" defaultValue={q.pod} maxLength={63} />
          <SearchField label="Who: @username or system" placeholder="Who: @username or system" name="actor" defaultValue={q.actor} maxLength={40} />
          <SelectField label="Kind" name="group" defaultValue={q.group} options={GROUP_OPTIONS} />
          <button type="submit" className={`${btn.secondary} ${btn.sm}`}>
            Show
          </button>
          {filtered && (
            <Link href="/admin/audit" className={s.tapLink}>
              Clear
            </Link>
          )}
        </Toolbar>
        {/* Dates are rarely needed: closed unless a date is set. */}
        <MoreDetails summary="Date range" open={!!(q.from || q.to)}>
          <div className={s.filters}>
            <DateField label="From" name="from" defaultValue={q.from} />
            <DateField label="To" name="to" defaultValue={q.to} />
          </div>
        </MoreDetails>
      </form>
      {r.rows.length === 0 ? (
        <EmptyState title={filtered ? 'Nothing matches' : 'The log is empty'} icon="history">
          {filtered ? 'Try fewer filters or a wider date range.' : 'Actions show up here as they happen.'}
        </EmptyState>
      ) : (
        <TableBox
          label="Audit log table"
          footer={
            <Pager
              from={from}
              to={to}
              total={r.total}
              prevHref={r.page > 1 ? href(q, r.page - 1) : undefined}
              nextHref={to < r.total ? href(q, r.page + 1) : undefined}
            />
          }
        >
          <table>
            <thead>
              <tr>
                <th scope="col" aria-sort="descending">
                  When
                </th>
                <th scope="col">Who</th>
                <th scope="col">What</th>
                <th scope="col">Target</th>
              </tr>
            </thead>
            <tbody>
              {r.rows.map((a) => {
                const k = auditKind(a.action);
                const t = auditTarget(a, r.logins);
                return (
                  <tr key={a.id}>
                    <td>
                      <When iso={a.at} text={short(a.at)} />
                    </td>
                    <td className={s.ownerCell}>{a.actor}</td>
                    <td className={tableCell.wrap}>
                      <span className={s.badges}>
                        <Badge tone={k.tone}>{k.word}</Badge>
                        <Clamp lines={1} className={s.wrapText}>
                          {auditText(a, r.logins)}
                        </Clamp>
                      </span>
                    </td>
                    <td className={s.podCell}>{t.kind === 'pod' ? <Addr name={t.name} /> : t.text ? t.text : <span className={s.muted}>–</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableBox>
      )}
    </AdminPage>
  );
}
