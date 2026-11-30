import { and, asc, eq, inArray } from 'drizzle-orm';
import { providerAccounts } from '@/db/schema';
import type { Deps, SignedInUser } from '@/lib/pods/service';
import type { KnownProvider, ProviderLogin } from './provider-login';

type Db = Pick<Deps, 'db'>['db'];
export type LinkedLogin = { provider: KnownProvider; login: string };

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

export async function accountLogin(db: Db, userId: number, fallbackLogin: string): Promise<ProviderLogin> {
  const [first] = (await linkedLogins(db, [userId])).get(userId) ?? [];
  return first ?? { provider: null, login: fallbackLogin };
}

export async function signInLogin(db: Db, user: SignedInUser): Promise<ProviderLogin> {
  const [row] = await db
    .select({ provider: providerAccounts.provider, login: providerAccounts.login })
    .from(providerAccounts)
    .where(and(eq(providerAccounts.provider, user.provider), eq(providerAccounts.providerAccountId, user.providerAccountId), eq(providerAccounts.userId, user.id)));
  return row ?? { provider: user.provider, login: user.login };
}

export function githubLoginOf(linked: readonly LinkedLogin[], fallbackLogin: string): string {
  if (linked.length === 0) return fallbackLogin;
  return linked.find((l) => l.provider === 'github')?.login ?? '';
}

export async function githubLogin(db: Db, userId: number, fallbackLogin: string): Promise<string> {
  return githubLoginOf((await linkedLogins(db, [userId])).get(userId) ?? [], fallbackLogin);
}
