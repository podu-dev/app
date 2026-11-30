import type { Account, NextAuthConfig } from 'next-auth';
import type { JWT } from 'next-auth/jwt';
import { getDb } from '@/db/client';
import { legacyGithubAccount, signInOutcome, type ResolvedAccount } from '@/lib/auth/accounts';
import { sameOriginRedirect } from '@/lib/auth/callback-url';
import { readSignInDestination, writeSignInNotice, type SignInNotice } from '@/lib/auth/signin-notice';
import { authCookies } from '@/lib/auth/cookies';
import { isProviderAccountId, isProviderId } from '@/lib/auth/provider-ids';
import { enabledProvider, enabledProviders, type FetchFn } from '@/lib/auth/providers';
import { adminSessionAtSignIn, adminSessionAtSignOut } from '@/lib/admin/session-flow';
import type { AdminSignIn } from '@/lib/admin/session';
import { getDeps } from '@/lib/deps';
import type { Deps } from '@/lib/pods/service';

type SignInDeps = {
  deps: () => Pick<Deps, 'db' | 'mailer' | 'now'>;
  fetchFn?: FetchFn;
  env?: Record<string, string | undefined>;
  notice?: (code: SignInNotice) => Promise<void>;
  destination?: () => Promise<string | null>;
};

type Resolved = ResolvedAccount & { accountLogin: string; twoFactor?: boolean };

const resolvedAt = new WeakMap<object, Resolved>();
const issuedAt = new WeakMap<object, AdminSignIn>();

export async function signInCallback(o: SignInDeps, account: Account | null | undefined, profile: unknown): Promise<boolean | string> {
  if (!account || !profile) return false;
  const def = enabledProvider(account.provider, o.env);
  if (!def) return false;
  const verified = await def.fetchVerified({ accessToken: account.access_token, profile }, o.fetchFn);
  if (!verified || verified.providerAccountId !== account.providerAccountId) return false;
  const resolved = await signInOutcome(o.deps(), def.id, verified);
  if (!resolved) return false;
  if ('refused' in resolved) {
    try {
      await (o.notice ?? writeSignInNotice)(resolved.refused);
    } catch (e) {
      console.error('sign-in notice not written', e instanceof Error ? e.name : 'unknown error');
    }
    let to: string | null = null;
    try {
      to = await (o.destination ?? readSignInDestination)();
    } catch {
      to = null;
    }
    return to ? `/signin?callbackUrl=${encodeURIComponent(to)}` : '/signin';
  }
  resolvedAt.set(account, { ...resolved, accountLogin: verified.login, twoFactor: verified.extra.twoFactor });
  return true;
}

export async function jwtCallback(db: () => Pick<Deps, 'db'>['db'], token: JWT, account: Account | null | undefined): Promise<JWT | null> {
  if (account) {
    const r = resolvedAt.get(account);
    resolvedAt.delete(account);
    if (!r) return null;
    issuedAt.set(account, { userId: r.userId, provider: r.provider, providerAccountId: r.providerAccountId, login: r.accountLogin, twoFactor: r.twoFactor });
    return { uid: r.userId, provider: r.provider, pid: r.providerAccountId, login: r.login };
  }
  if (isProviderId(token.provider) && isProviderAccountId(token.pid)) return token;
  const uid = Number(token.uid);
  if (!(await legacyGithubAccount(db(), uid))) return null;
  return { ...token, provider: 'github', pid: String(uid) };
}

export async function signInEvent(deps: () => Pick<Deps, 'db' | 'mailer' | 'now'>, account: Account | null | undefined): Promise<void> {
  if (!account) return;
  const a = issuedAt.get(account);
  issuedAt.delete(account);
  if (!a) return;
  await adminSessionAtSignIn(deps(), a);
}

export function authConfig(): NextAuthConfig {
  return {
    providers: enabledProviders().map((p) => p.authjs()),
    session: { strategy: 'jwt' },
    cookies: authCookies(),
    pages: { signIn: '/signin', error: '/signin' },
    events: {
      signIn({ account }) {
        return signInEvent(getDeps, account);
      },
      signOut() {
        return adminSessionAtSignOut(getDeps());
      },
    },
    callbacks: {
      redirect({ url, baseUrl }) {
        return sameOriginRedirect(url, baseUrl);
      },
      signIn({ account, profile }) {
        return signInCallback({ deps: getDeps }, account, profile);
      },
      jwt({ token, account }) {
        return jwtCallback(getDb, token, account);
      },
      session({ session, token }) {
        const user = session.user as unknown as { id: number; login: string; provider: string; providerAccountId: string };
        user.id = Number(token.uid);
        user.login = String(token.login ?? '');
        user.provider = String(token.provider ?? '');
        user.providerAccountId = String(token.pid ?? '');
        return session;
      },
    },
  };
}
