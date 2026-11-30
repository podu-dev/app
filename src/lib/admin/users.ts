import { asc, count, desc, eq, ilike, isNotNull, or, sql, type SQL } from 'drizzle-orm';
import { admins, users } from '@/db/schema';
import { deleteUserAccount } from '@/lib/account/delete';
import type { KnownProvider } from '@/lib/account/provider-login';
import { linkedLogins, type LinkedLogin } from '@/lib/account/sign-ins';
import { effectivePodLimit, type Deps, type SessionUser } from '@/lib/pods/service';
import { containsPattern, podCountOfUser, requiredNote, type AdminResult } from './common';
import { cleanSearch } from '@/lib/text';

export type AdminUser = {
  id: number;
  login: string;
  accountCreated: string;
  joinedAt: string;
  lastLoginAt: string | null;
  pods: number;
  podLimit: number | null;
  podLimitReason: string | null;
  effectiveLimit: number;
  banned: boolean;
  bannedAt: string | null;
  banReason: string | null;
  admin: boolean;
  adminVia: KnownProvider | null;
  providers: LinkedLogin[];
  ageProvider: KnownProvider | null;
};

export const USER_FILTERS = ['all', 'banned', 'limit'] as const;
export type UserFilter = (typeof USER_FILTERS)[number];
export const USER_SORTS = ['joined', 'login', 'seen', 'pods'] as const;
export type UserSort = (typeof USER_SORTS)[number];
export const USERS_PAGE = 25;
export type UserQuery = { q: string; filter: UserFilter; sort: UserSort; dir: 'asc' | 'desc'; page: number };

const ID_RE = /^[1-9][0-9]{0,15}$/;
const pick = <T extends string>(v: string | undefined, all: readonly T[], fallback: T): T => (all.includes(v as T) ? (v as T) : fallback);

export function userQuery(raw: { q?: string; filter?: string; sort?: string; dir?: string; page?: string }): UserQuery {
  const page = /^[1-9][0-9]{0,5}$/.test(raw.page ?? '') ? Number(raw.page) : 1;
  const q = cleanSearch(raw.q).replace(/^@/, '').trim();
  return { q, filter: pick(raw.filter, USER_FILTERS, 'all'), sort: pick(raw.sort, USER_SORTS, 'joined'), dir: pick(raw.dir, ['asc', 'desc'] as const, 'desc'), page };
}

const byLinkedLogin = (pattern: string) =>
  sql`exists (select 1 from "provider_accounts" where "provider_accounts"."user_id" = "users"."id" and "provider_accounts"."login" ilike ${pattern})`;

function whereOf(q: UserQuery): SQL | undefined {
  const parts: SQL[] = [];
  if (q.q) {
    const pattern = containsPattern(q.q);
    const byLogin = or(ilike(users.login, pattern), byLinkedLogin(pattern))!;
    parts.push(ID_RE.test(q.q) && Number.isSafeInteger(Number(q.q)) ? or(eq(users.id, Number(q.q)), byLogin)! : byLogin);
  }
  if (q.filter === 'banned') parts.push(isNotNull(users.bannedAt));
  if (q.filter === 'limit') parts.push(isNotNull(users.podLimit));
  return parts.length ? sql.join(parts, sql` and `) : undefined;
}

function orderOf(q: UserQuery): SQL[] {
  const dir = q.dir === 'asc' ? asc : desc;
  switch (q.sort) {
    case 'login':
      return [dir(sql`lower(${users.login})`), asc(users.id)];
    case 'seen':
      return [q.dir === 'asc' ? sql`${users.lastLoginAt} asc nulls first` : sql`${users.lastLoginAt} desc nulls last`, desc(users.id)];
    case 'pods':
      return [dir(podCountOfUser), desc(users.createdAt), desc(users.id)];
    default:
      return [dir(users.createdAt), dir(users.id)];
  }
}

export type UserPage = { rows: AdminUser[]; total: number; page: number; pageSize: number };

export async function listUsersPage(deps: Pick<Deps, 'db'>, q: UserQuery, pageSize = USERS_PAGE): Promise<UserPage> {
  const where = whereOf(q);
  const [rows, [{ n }]] = await Promise.all([
    deps.db
      .select({
        id: users.id,
        login: users.login,
        ghCreatedAt: users.ghCreatedAt,
        createdAt: users.createdAt,
        lastLoginAt: users.lastLoginAt,
        podLimit: users.podLimit,
        podLimitReason: users.podLimitReason,
        bannedAt: users.bannedAt,
        banReason: users.banReason,
        pods: podCountOfUser,
        admin: sql<boolean>`exists (select 1 from ${admins} where "admins"."user_id" = "users"."id")`,
        adminVia: sql<KnownProvider | null>`(select "admins"."provider" from ${admins} where "admins"."user_id" = "users"."id" order by "admins"."provider" limit 1)`,
        ageProvider: sql<KnownProvider | null>`(select "provider_accounts"."provider" from "provider_accounts" where "provider_accounts"."user_id" = "users"."id" order by "provider_accounts"."account_created_at", "provider_accounts"."id" limit 1)`,
      })
      .from(users)
      .where(where)
      .orderBy(...orderOf(q))
      .limit(pageSize)
      .offset((q.page - 1) * pageSize),
    deps.db.select({ n: count() }).from(users).where(where),
  ]);
  const linked = await linkedLogins(deps.db, rows.map((u) => u.id));
  return {
    total: n,
    page: q.page,
    pageSize,
    rows: rows.map((u) => ({
      id: u.id,
      login: u.login,
      accountCreated: u.ghCreatedAt.toISOString(),
      joinedAt: u.createdAt.toISOString(),
      lastLoginAt: u.lastLoginAt ? u.lastLoginAt.toISOString() : null,
      pods: Number(u.pods),
      podLimit: u.podLimit,
      podLimitReason: u.podLimitReason,
      effectiveLimit: effectivePodLimit(u),
      banned: u.bannedAt !== null,
      bannedAt: u.bannedAt ? u.bannedAt.toISOString() : null,
      banReason: u.banReason,
      admin: u.admin === true,
      adminVia: u.adminVia ?? null,
      providers: linked.get(u.id) ?? [],
      ageProvider: u.ageProvider ?? null,
    })),
  };
}

export function deleteUserData(deps: Deps, admin: SessionUser, userId: number, note: string): Promise<AdminResult> {
  const n = requiredNote(note);
  if ('ok' in n) return Promise.resolve(n);
  return deleteUserAccount(deps, userId, { by: 'admin', admin, note: n.note });
}
