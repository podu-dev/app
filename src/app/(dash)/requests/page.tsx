import Link from 'next/link';
import type { Metadata } from 'next';
import btn from '@/components/button.module.css';
import { Badge, type BadgeTone } from '@/components/ui/badge';
import { Icon } from '@/components/ui/icon';
import { Page, PageHead } from '@/components/ui/page';
import { Addr } from '@/components/ui/rec-line';
import { EmptyState } from '@/components/ui/states';
import { TableBox, tableCell } from '@/components/ui/table-box';
import { Tabs } from '@/components/ui/tabs';
import { pathWithQuery, requireUser, type SearchParams } from '@/lib/auth/require';
import { getDeps } from '@/lib/deps';
import { listMyPods } from '@/lib/pods/queries';
import { listMyMxRequests } from '@/lib/requests/mx';
import { listMyNameRequests } from '@/lib/requests/names';
import { listMyNsRequests } from '@/lib/requests/ns';
import { DECIDED_WINDOW_DAYS, type RequestStatus } from '@/lib/requests/shared';
import { filterRequests, KIND_LABEL, parseRequestFilter, requestRows, requestsHref, STATUS_LABEL, statusCounts, type RequestRow } from './request-rows';
import { TypeFilter } from './type-filter';
import s from './requests.module.css';

export const metadata: Metadata = { title: 'Requests', robots: { index: false, follow: false } };

const TONE: Record<RequestStatus, BadgeTone> = { open: 'warn', approved: 'ok', rejected: 'bad' };
const plural = (n: number) => `${n} ${n === 1 ? 'request' : 'requests'}`;

function Row({ r }: { r: RequestRow }) {
  return (
    <tr id={r.anchor ?? undefined}>
      <td>
        <Addr name={r.name} />
      </td>
      <td>
        <span className={s.kind}>
          {KIND_LABEL[r.kind]}
          {r.detail && <span className={s.sub}>{r.detail}</span>}
        </span>
      </td>
      <td className={s.num}>{r.sent}</td>
      <td className={tableCell.wrap}>
        <span className={s.status}>
          <Badge tone={TONE[r.status]} dot={r.status !== 'rejected'}>
            {STATUS_LABEL[r.status]}
          </Badge>
          {r.decided ? <span className={s.sub}>Decided {r.decided}</span> : <span className={s.sub}>Usually within a day</span>}
        </span>
      </td>
      <td className={tableCell.wrap}>{r.note && <span className={s.note}>{r.note}</span>}</td>
      <td className={tableCell.r}>
        {r.action && (
          <Link href={r.action.href} className={`${r.action.label === 'Point it' ? btn.primary : btn.ghost} ${btn.sm}`}>
            {r.action.label}
            <span className="sr-only"> {r.name}.podu.dev</span>
          </Link>
        )}
      </td>
    </tr>
  );
}

const newRequest = (
  <Link href="/requests/new" className={`${btn.primary} ${btn.sm}`}>
    <Icon name="plus" small />
    New request
  </Link>
);

/**
 * Requests: the user's NS, email (MX) and name requests in one
 * table, newest first: open ones, and decided ones for 30 days with the admin's note. Status tabs and a type filter in
 * the URL. Signed in only.
 */
export default async function RequestsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const user = await requireUser(pathWithQuery('/requests', params));
  const deps = getDeps();
  const [ns, mx, names, pods] = await Promise.all([listMyNsRequests(deps, user), listMyMxRequests(deps, user), listMyNameRequests(deps, user), listMyPods(deps, user)]);
  const rows = requestRows(ns, mx, names, new Map(pods.map((p) => [p.name, p])));
  const filter = parseRequestFilter(params);
  const shown = filterRequests(rows, filter);
  const counts = statusCounts(rows, filter.kind);
  const tabs = (
    [
      ['all', 'All'],
      ['open', 'Waiting'],
      ['decided', 'Decided'],
    ] as const
  ).map(([key, label]) => ({ key, label, href: requestsHref({ ...filter, status: key }), count: counts[key], countLabel: counts[key] === 1 ? 'request' : 'requests' }));

  return (
    <Page>
      <PageHead
        title="Requests"
        sub="Email (MX), your own nameservers (NS) and reserved names are checked by hand first, usually within a day."
        actions={rows.length > 0 && newRequest}
      />
      {rows.length === 0 ? (
        <EmptyState title="No requests yet" icon="inbox" action={newRequest}>
          Email (MX), your own nameservers and reserved names need a request.
        </EmptyState>
      ) : (
        <>
          <div className={s.filters}>
            <Tabs label="Filter requests by status" items={tabs} current={filter.status} />
            <TypeFilter status={filter.status} kind={filter.kind} />
          </div>
          {shown.length === 0 ? (
            <EmptyState
              title="No requests match"
              icon="inbox"
              action={
                <Link href="/requests" className={`${btn.secondary} ${btn.sm}`}>
                  Show all requests
                </Link>
              }
            >
              {`You have ${plural(rows.length)} in all.`}
            </EmptyState>
          ) : (
            <div className={s.box}>
              <TableBox label="Your requests">
                <table>
                  <caption className="sr-only">Your requests, newest first</caption>
                  <thead>
                    <tr>
                      <th scope="col">Pod</th>
                      <th scope="col">Request</th>
                      <th scope="col" aria-sort="descending">
                        Sent
                      </th>
                      <th scope="col">Status</th>
                      <th scope="col">Reviewer note</th>
                      <th scope="col" className={tableCell.r}>
                        <span className="sr-only">Actions</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {shown.map((r) => (
                      <Row key={r.key} r={r} />
                    ))}
                  </tbody>
                </table>
              </TableBox>
            </div>
          )}
        </>
      )}
      <p className={s.small}>
        Decided requests stay here for {DECIDED_WINDOW_DAYS} days. We email you when a request is decided.
      </p>
    </Page>
  );
}
