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

/**
 * The Auth.js config. No cookie ever gets a Domain attribute, so the session stays host-only (dash.podu.dev's cookie is
 * never sent to www or a pod under podu.dev). Over https (AUTH_URL https) every cookie is `__Host-` prefixed, so a pod
 * on a sibling host can't set or shadow it (src/lib/auth/cookies.ts); local http keeps the plain default names.
 * tests/auth/cookies.test.ts checks this.
 * The base URL (callbacks https://dash.podu.dev/api/auth/callback/<provider>) comes from AUTH_URL.
 * Sign-in and its errors use the branded /signin page; every redirect Auth.js makes stays on this origin
 * (src/lib/auth/callback-url.ts).
 *
 * Session contents (a signed JWT): `uid` is the Podu user id that account resolution found in the database
 * (src/lib/auth/accounts.ts), never the provider's profile id; `provider` and `pid` are the exact account signed in
 * with (admin rights belong to one such account); `login` is the Podu account's login. A session made before
 * `provider`/`pid` existed counts as the GitHub sign-in with the same id when that GitHub account belongs to the user,
 * and is ended otherwise (the person signs in again).
 */

type SignInDeps = {
  deps: () => Pick<Deps, 'db' | 'mailer' | 'now'>;
  fetchFn?: FetchFn;
  env?: Record<string, string | undefined>;
  /** Where a refusal's reason goes (the sign-in notice cookie by default). */
  notice?: (code: SignInNotice) => Promise<void>;
  /** Where the refused sign-in was headed (Auth.js's callback-url cookie by default), to keep it for the next try. */
  destination?: () => Promise<string | null>;
};

/** `accountLogin`: the login at the provider signed in with (for a linked account, not the Podu account's login). */
type Resolved = ResolvedAccount & { accountLogin: string; twoFactor?: boolean };

/**
 * What signIn resolved, kept for the jwt callback of the same sign-in. Auth.js passes the very same `account` object to
 * the signIn and jwt callbacks and to the signIn event, so nothing from the provider can stand in for it.
 */
const resolvedAt = new WeakMap<object, Resolved>();
/** Sign-ins whose session the jwt callback issued, for the signIn event (the admin session). */
const issuedAt = new WeakMap<object, AdminSignIn>();

/**
 * The signIn callback: verify with the provider, resolve the Podu user, remember it for the jwt callback. A refusal the
 * person can fix leaves its reason in the sign-in notice cookie and returns plain /signin, which Auth.js redirects to
 * (through sameOriginRedirect). If the cookie can't be written the person still lands on /signin.
 */
export async function signInCallback(o: SignInDeps, account: Account | null | undefined, profile: unknown): Promise<boolean | string> {
  if (!account || !profile) return false;
  const def = enabledProvider(account.provider, o.env);
  if (!def) return false;
  const verified = await def.fetchVerified({ accessToken: account.access_token, profile }, o.fetchFn);
  // The account Auth.js signed in and the profile must be the same provider account.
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

/**
 * The jwt callback. At sign-in (`account` given) the token is built only from what signIn resolved for that same
 * account; nothing resolved → no session. Later calls keep the token, upgrading or ending a session made before it
 * carried the sign-in account.
 */
export async function jwtCallback(db: () => Pick<Deps, 'db'>['db'], token: JWT, account: Account | null | undefined): Promise<JWT | null> {
  if (account) {
    const r = resolvedAt.get(account);
    resolvedAt.delete(account);
    if (!r) return null;
    // The admin alert and audit row name the account actually used, by its own login there.
    issuedAt.set(account, { userId: r.userId, provider: r.provider, providerAccountId: r.providerAccountId, login: r.accountLogin, twoFactor: r.twoFactor });
    return { uid: r.userId, provider: r.provider, pid: r.providerAccountId, login: r.login };
  }
  if (isProviderId(token.provider) && isProviderAccountId(token.pid)) return token;
  const uid = Number(token.uid);
  if (!(await legacyGithubAccount(db(), uid))) return null;
  return { ...token, provider: 'github', pid: String(uid) };
}

/**
 * The signIn event: Auth.js fires it after the jwt callback, once the session cookie is set, in the same route handler
 * request (/api/auth/callback/<provider>). Only a sign-in whose session the jwt callback issued counts; its admin
 * session cookie is written through Next's request cookies, which Next adds to the callback's response.
 */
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
      // Sign-out through /api/auth/signout directly also ends the admin session (the menu's action does it first).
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
        // `account` is only present on sign-in.
        return jwtCallback(getDb, token, account);
      },
      session({ session, token }) {
        // The session type is intersected with AdapterUser (string id) in this callback, hence the cast.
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
