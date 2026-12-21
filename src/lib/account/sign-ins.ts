import { and, asc, eq, inArray } from 'drizzle-orm';
import { providerAccounts } from '@/db/schema';
import type { Deps, SignedInUser } from '@/lib/pods/service';
import type { KnownProvider, ProviderLogin } from './provider-login';

/** Reads of a user's sign-in accounts (provider_accounts) for display. Never writes, never used for access checks. */

type Db = Pick<Deps, 'db'>['db'];
export type LinkedLogin = { provider: KnownProvider; login: string };

/** Each user's sign-in accounts, oldest first (the first one made the account), in one query. Users with none map to []. */
export async function linkedLogins(db: Db, userIds: readonly number[]): Promise<Map<number, LinkedLogin[]>> {
  const out = new Map<number, LinkedLogin[]>(userIds.map((id) => [id, []]));
  if (userIds.length === 0) return out;
  const rows = await db
    .select({ userId: providerAccounts.userId, provider: providerAccounts.provider, login: providerAccounts.login })
    .from(providerAccounts)
    .where(inArray(providerAccounts.userId, [...new Set(userIds)]))
    .orderBy(asc(providerAccounts.userId), asc(providerAccounts.id));
  for (const r of rows) out.get(r.userId)?.push({ provider: r.provider, login: r.login });
  return out;
}

/**
 * The login a user's account name comes from: users.login mirrors the oldest sign-in account, so this is that
 * account's provider and login. A user with no sign-in account rows keeps `fallbackLogin` with no provider.
 */
export async function accountLogin(db: Db, userId: number, fallbackLogin: string): Promise<ProviderLogin> {
  const [first] = (await linkedLogins(db, [userId])).get(userId) ?? [];
  return first ?? { provider: null, login: fallbackLogin };
}

/**
 * The account the session signed in with, as "GitLab @alice": its own login at that provider. A session from before
 * the accounts table (no row yet) shows the session's provider with the account login.
 */
export async function signInLogin(db: Db, user: SignedInUser): Promise<ProviderLogin> {
  const [row] = await db
    .select({ provider: providerAccounts.provider, login: providerAccounts.login })
    .from(providerAccounts)
    .where(and(eq(providerAccounts.provider, user.provider), eq(providerAccounts.providerAccountId, user.providerAccountId), eq(providerAccounts.userId, user.id)));
  return row ?? { provider: user.provider, login: user.login };
}

/** The GitHub login among a user's sign-in accounts (see githubLogin), from rows already read with linkedLogins. */
export function githubLoginOf(linked: readonly LinkedLogin[], fallbackLogin: string): string {
  if (linked.length === 0) return fallbackLogin;
  return linked.find((l) => l.provider === 'github')?.login ?? '';
}

/**
 * The user's GitHub username, for names GitHub builds from it (GitHub Pages verification), or '' when no GitHub
 * account is linked. A user with no sign-in account rows is from before they were stored, when every sign-in was
 * GitHub, so `fallbackLogin` (their account login) is their GitHub login.
 */
export async function githubLogin(db: Db, userId: number, fallbackLogin: string): Promise<string> {
  return githubLoginOf((await linkedLogins(db, [userId])).get(userId) ?? [], fallbackLogin);
}
