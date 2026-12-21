import Link from 'next/link';
import btn from '@/components/button.module.css';
import { Badge } from '@/components/ui/badge';
import { Clamp } from '@/components/ui/clamp';
import { EmptyState } from '@/components/ui/states';
import { Pager, SortHeader, TableBox, tableCell, type SortDirection } from '@/components/ui/table-box';
import { SearchField, SelectField, Toolbar } from '@/components/ui/toolbar';
import { ProviderLogin } from '@/components/ui/provider-icon';
import { agoText } from '@/app/(dash)/pods/pod-summary';
import { pathWithQuery, requireAdminPage } from '@/lib/auth/require';
import { listUsersPage, userQuery, type AdminUser, type UserQuery, type UserSort } from '@/lib/admin/users';
import { getDeps } from '@/lib/deps';
import { PROVIDER_NAMES, type KnownProvider } from '@/lib/account/provider-login';
import { effectivePodLimit } from '@/lib/pods/service';
import { adminMetadata, param, query, type SearchParams } from '../shell';
import { AdminPage, When } from '../ops-ui';
import { LimitEditor, LimitPanel, UserActions } from './user-actions';
import s from '../ops.module.css';
import uc from './users.module.css';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;
export const generateMetadata = adminMetadata('Users');

const FILTERS = [
  { value: 'all', label: 'All users' },
  { value: 'limit', label: 'Personal pod limit' },
  { value: 'banned', label: 'Banned' },
];

const href = (q: UserQuery, over: Partial<UserQuery> = {}) => {
  const v = { ...q, ...over };
  const fallbackDir = v.sort === 'login' ? 'asc' : 'desc';
  return query('/admin/users', {
    q: v.q || undefined,
    filter: v.filter === 'all' ? undefined : v.filter,
    sort: v.sort === 'joined' ? undefined : v.sort,
    dir: v.dir === fallbackDir ? undefined : v.dir,
    page: v.page === 1 ? undefined : v.page,
  });
};

function sortProps(q: UserQuery, col: UserSort): { direction?: SortDirection; href: string } {
  const on = q.sort === col;
  const next = on ? (q.dir === 'asc' ? 'desc' : 'asc') : col === 'login' ? 'asc' : 'desc';
  return { direction: on ? (q.dir === 'asc' ? 'ascending' : 'descending') : undefined, href: href(q, { sort: col, dir: next, page: 1 }) };
}

/**
 * "GitHub · 2 years": the age of the oldest linked account and its provider (the 30-day account-age rule reads the
 * same date). Without a linked account row: "Account · 2 years".
 */
function accountAge(iso: string, now: Date, provider: KnownProvider | null): string {
  const days = Math.floor((now.getTime() - new Date(iso).getTime()) / 86_400_000);
  const age = days < 60 ? `${Math.max(0, days)} days` : days < 730 ? `${Math.floor(days / 30)} months` : `${Math.floor(days / 365)} years`;
  return `${provider ? PROVIDER_NAMES[provider] : 'Account'} · ${age}`;
}

/** "Personal limit: <reason>" for a user with their own pod limit, else nothing. */
function limitTitle(u: { podLimit: number | null; podLimitReason: string | null }): string | undefined {
  if (u.podLimit === null) return undefined;
  return u.podLimitReason ? `Personal limit: ${u.podLimitReason}` : 'Personal limit';
}

/**
 * The sign-ins linked to the user, only when they add something: more than one provider, or a login at the provider
 * that differs from the Podu username. One GitHub sign-in with the same name would only repeat the line above it.
 */
function SignIns({ user }: { user: AdminUser }) {
  if (user.providers.length === 0) return null;
  if (user.providers.length === 1 && user.providers[0].login === user.login) return null;
  return (
    <ul className={uc.signIns} aria-label={`Sign-ins of @${user.login}`}>
      {user.providers.map((p) => (
        <li key={`${p.provider}:${p.login}`} className={uc.signIn}>
          <ProviderLogin provider={p.provider} login={p.login} truncate />
        </li>
      ))}
    </ul>
  );
}

function Status({ u, admin }: { u: AdminUser; admin: boolean }) {
  // The ban reason is long: one muted line in the row, the rest behind Show more.
  if (u.banned)
    return (
      <>
        <Badge tone="bad">Banned</Badge>
        {u.banReason && <Clamp lines={1} className={`${s.cellSub} ${uc.reason}`}>{u.banReason}</Clamp>}
      </>
    );
  // Admin opens only through that one sign-in account (a linked one never gives admin): name its provider.
  if (admin) return <Badge tone="outline">{u.adminVia ? `Admin · ${PROVIDER_NAMES[u.adminVia]}` : 'Admin'}</Badge>;
  return (
    <Badge tone="ok" dot>
      Active
    </Badge>
  );
}

/** Admin › Users: search, filters, pods against the limit, sign-in dates, limits and bans with a reason. */
export default async function AdminUsersPage({ searchParams }: { searchParams: SearchParams }) {
  const sp = await searchParams;
  await requireAdminPage(pathWithQuery('/admin/users', sp));
  const q = userQuery({ q: param(sp, 'q'), filter: param(sp, 'filter'), sort: param(sp, 'sort'), dir: param(sp, 'dir'), page: param(sp, 'page') });
  const now = new Date();
  const r = await listUsersPage(getDeps(), q);
  const from = r.total === 0 ? 0 : (r.page - 1) * r.pageSize + 1;
  const to = Math.min(r.total, r.page * r.pageSize);
  const filtered = q.q !== '' || q.filter !== 'all';
  return (
    <AdminPage title="Users" sub="Everyone who has signed in. Limits and bans need a reason and go in the audit log.">
      <form method="get" action="/admin/users" role="search" aria-label="Find users">
        <Toolbar>
          <SearchField label="Search @username or user id" name="q" defaultValue={q.q} maxLength={100} />
          <SelectField label="Show" name="filter" defaultValue={q.filter} options={FILTERS} />
          <button type="submit" className={`${btn.secondary} ${btn.sm}`}>
            Show
          </button>
          {filtered && (
            <Link href="/admin/users" className={s.tapLink}>
              Clear
            </Link>
          )}
        </Toolbar>
      </form>
      <LimitEditor>
        {r.rows.length === 0 ? (
          <EmptyState title={filtered ? 'No users match' : 'No users yet'} icon="users">
            {filtered ? 'Try another name or filter.' : 'People show up here after they sign in.'}
          </EmptyState>
        ) : (
          <TableBox
            label="Users table"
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
            <table className={uc.table}>
              <thead>
                <tr>
                  <SortHeader label="User" {...sortProps(q, 'login')} />
                  <SortHeader label="Pods" {...sortProps(q, 'pods')} />
                  <SortHeader label="Last sign-in" {...sortProps(q, 'seen')} />
                  <th scope="col">Status</th>
                  <th scope="col" className={`${tableCell.r} ${uc.actionsCol}`}>
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {r.rows.map((u) => (
                  <tr key={u.id}>
                    <td className={uc.userCell}>
                      <b className={uc.name}>@{u.login}</b>
                      <SignIns user={u} />
                      <span className={s.cellSub}>{accountAge(u.accountCreated, now, u.ageProvider)}</span>
                    </td>
                    <td className={uc.podsCell}>
                      {/* Just "2 of 15": the link to their pods when there are any; a personal limit in the title. */}
                      {u.pods > 0 ? (
                        <Link href={`/admin/pods?q=${encodeURIComponent('@' + u.login)}`} className={s.tapLink} title={limitTitle(u)}>
                          {/* Label in name (WCAG 2.5.3): the accessible name starts with the visible text. */}
                          {`${u.pods} of ${u.effectiveLimit}`}
                          <span className="sr-only"> pods: see the pods of @{u.login}</span>
                        </Link>
                      ) : (
                        <span title={limitTitle(u)}>{`${u.pods} of ${u.effectiveLimit}`}</span>
                      )}
                    </td>
                    <td>{u.lastLoginAt ? <When iso={u.lastLoginAt} text={agoText(u.lastLoginAt, now)} /> : <span className={s.muted}>Never</span>}</td>
                    <td className={uc.statusCell}>
                      <Status u={u} admin={u.admin} />
                    </td>
                    <td className={`${tableCell.r} ${uc.actionsCol}`}>
                      <UserActions user={{ id: u.id, login: u.login, podLimit: u.podLimit, pods: u.pods, defaultLimit: effectivePodLimit({ podLimit: null }), banned: u.banned }} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </TableBox>
        )}
        <LimitPanel />
      </LimitEditor>
    </AdminPage>
  );
}
