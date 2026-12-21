/**
 * The admin session at sign-in and sign-out, the way Auth.js runs them: signIn callback, jwt callback, then the signIn
 * event with the very same account object; the cookie goes through the request cookies (the test jar here).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Account } from 'next-auth';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import { addAdminRow } from '../helpers/admins';
import { clearJar, jar, setAdminCookie } from '../helpers/admin-cookie';
import type { Db } from '@/db/client';
import { adminSessions, auditLog, providerAccounts, users } from '@/db/schema';
import type { FetchFn } from '@/lib/auth/providers';
import { hashToken } from '@/lib/admin/session';
import { hintMatches } from '@/lib/admin/two-factor-hint';
import { RecordingMailer } from '@/lib/mail/types';

const h = vi.hoisted(() => ({ session: null as unknown, deps: null as unknown, signOut: vi.fn(async () => {}) }));
vi.mock('@/auth', () => ({ auth: async () => h.session, signOut: h.signOut }));
vi.mock('@/lib/deps', () => ({ getDeps: () => h.deps }));

import { authConfig, jwtCallback, signInCallback, signInEvent } from '@/lib/auth/config';
import { requireAdmin } from '@/lib/admin/guard';
import { signOutAction } from '@/lib/auth/sign-out';

const OWNER_ID = 108043975;
const OTHER_ADMIN = 4242;
const GITLAB_ON = { AUTH_GITLAB_ID: 'id', AUTH_GITLAB_SECRET: 'secret' };
const NOW = new Date('2027-03-01T09:30:00Z');
const SECRET = 'test-secret-'.repeat(4);
let db: Db;
let mailer: RecordingMailer;
const deps = () => ({ db, mailer, now: () => NOW });
const emails: FetchFn = async () => Response.json([{ email: 'owner@example.com', primary: true, verified: true }]);
const account = (provider: string, providerAccountId: string): Account => ({ provider, providerAccountId, type: 'oauth', access_token: 'tok' });
const ghProfile = (over: Record<string, unknown> = {}) => ({ id: OWNER_ID, login: 'IamOwner', created_at: '2018-01-01T00:00:00Z', two_factor_authentication: true, ...over });

/** One whole sign-in: signIn, jwt, then the signIn event, all with the same account object; the session as auth() returns it. */
async function signIn(provider: string, profile: Record<string, unknown>) {
  const acc = account(provider, String(profile.id));
  const ok = await signInCallback({ deps, fetchFn: emails, env: GITLAB_ON }, acc, profile);
  const token = ok ? await jwtCallback(() => db, { sub: String(profile.id) }, acc) : null;
  await signInEvent(deps, acc);
  h.session = token ? { user: { id: token.uid, login: token.login, provider: token.provider, providerAccountId: token.pid } } : null;
  return token;
}
const sessions = () => db.select().from(adminSessions);

beforeAll(async () => {
  db = await createTestDb();
  await db.insert(users).values({ id: OWNER_ID, login: 'IamOwner', email: 'owner@example.com', ghCreatedAt: new Date('2018-01-01') });
  await db.insert(providerAccounts).values({ userId: OWNER_ID, provider: 'github', providerAccountId: String(OWNER_ID), login: 'IamOwner', accountCreatedAt: new Date('2018-01-01') });
  await addAdminRow(db, OWNER_ID, 'github', String(OWNER_ID));
  await db.insert(users).values({ id: OTHER_ADMIN, login: 'second', ghCreatedAt: new Date('2018-01-01') });
  await db.insert(providerAccounts).values({ userId: OTHER_ADMIN, provider: 'github', providerAccountId: String(OTHER_ADMIN), login: 'second', accountCreatedAt: new Date('2018-01-01') });
  await addAdminRow(db, OTHER_ADMIN, 'github', String(OTHER_ADMIN));
});
beforeEach(async () => {
  await db.delete(adminSessions);
  await db.delete(auditLog);
  clearJar();
  mailer = new RecordingMailer();
  h.session = null;
  h.deps = deps();
  h.signOut.mockClear();
  vi.stubEnv('AUTH_SECRET', SECRET);
});
afterEach(() => vi.unstubAllEnvs());

describe('admin session at sign-in', () => {
  it('the owner through GitHub with two-factor on: a session row, the cookie holds its token, the alert and audit row; Admin opens', async () => {
    await signIn('github', ghProfile());
    const [row] = await sessions();
    expect(jar.session).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(row.tokenHash).toBe(hashToken(jar.session!));
    expect(row).toMatchObject({ provider: 'github', providerAccountId: String(OWNER_ID) });
    expect(mailer.sent.map((m) => [m.to, m.subject])).toEqual([['hello@podu.dev', 'Admin sign-in to Podu at 1 March 2027, 09:30 UTC with GitHub @IamOwner']]);
    expect(await db.select().from(auditLog).where(eq(auditLog.action, 'admin_sign_in'))).toHaveLength(1);
    expect(await requireAdmin()).toMatchObject({ id: OWNER_ID, provider: 'github' });
  });

  it('the same JWT without the admin cookie (a forged or stolen session alone) opens nothing', async () => {
    await signIn('github', ghProfile());
    jar.session = null;
    expect(await requireAdmin()).toBeNull();
  });

  it('GitHub did not report two-factor status: a session, and the alert says so', async () => {
    const p = ghProfile();
    delete (p as Record<string, unknown>).two_factor_authentication;
    await signIn('github', p);
    expect(await sessions()).toHaveLength(1);
    expect(mailer.sent[0].text).toContain('GitHub did not report two-factor status');
    expect(await requireAdmin()).not.toBeNull();
  });

  it('two-factor off: signed in as a user, no admin session, no alert; the hint cookie matches that account only', async () => {
    const token = await signIn('github', ghProfile({ two_factor_authentication: false }));
    expect(token).not.toBeNull();
    expect(await sessions()).toEqual([]);
    expect(jar.session).toBeNull();
    expect(mailer.sent).toEqual([]);
    expect(await requireAdmin()).toBeNull();
    expect(hintMatches(jar.hint, { provider: 'github', providerAccountId: String(OWNER_ID) })).toBe(true);
    expect(hintMatches(jar.hint, { provider: 'gitlab', providerAccountId: '9901' })).toBe(false);
    // Signing in again with two-factor on clears the hint.
    await signIn('github', ghProfile());
    expect(jar.hint).toBeNull();
    expect(await requireAdmin()).not.toBeNull();
  });

  it('the owner through a linked GitLab account (same verified email): the same user, no admin session, 404', async () => {
    const token = await signIn('gitlab', { id: 9901, username: 'owner-gl', created_at: '2018-01-01T00:00:00Z', email: 'owner@example.com', confirmed_at: '2018-01-02T00:00:00Z' });
    expect(token?.uid).toBe(OWNER_ID);
    expect(await sessions()).toEqual([]);
    expect(jar.session).toBeNull();
    expect(jar.hint).toBeNull();
    expect(await requireAdmin()).toBeNull();
  });

  it('a GitLab account whose id is 108043975: never the owner, never an admin session', async () => {
    const token = await signIn('gitlab', { id: OWNER_ID, username: 'impostor', created_at: '2018-01-01T00:00:00Z', email: 'imp@example.com', confirmed_at: '2018-01-02T00:00:00Z' });
    expect(token?.uid).not.toBe(OWNER_ID);
    expect(await sessions()).toEqual([]);
    expect(await requireAdmin()).toBeNull();
    // Even its session pointed at the owner's user id.
    h.session = { user: { id: OWNER_ID, login: 'x', provider: 'gitlab', providerAccountId: String(OWNER_ID) } };
    expect(await requireAdmin()).toBeNull();
  });

  it("a new sign-in ends the browser's earlier admin session, whoever signs in", async () => {
    await signIn('github', ghProfile());
    const first = jar.session!;
    await signIn('github', { id: 5555, login: 'someone', created_at: '2018-01-01T00:00:00Z' });
    expect(await sessions()).toEqual([]);
    expect(jar.session).toBeNull();
    // The old token, put back by hand, opens nothing.
    jar.session = first;
    h.session = { user: { id: OWNER_ID, login: 'IamOwner', provider: 'github', providerAccountId: String(OWNER_ID) } };
    expect(await requireAdmin()).toBeNull();
  });

  describe("an admin account's sign-in ends all its earlier admin sessions, even without the admin cookie (the OAuth callback is cross-site, so the Strict cookie isn't sent)", () => {
    /** A live session of the owner made in another browser (or this one, its cookie not sent), and one of another admin. */
    async function earlier() {
      await signIn('github', ghProfile());
      const [mine] = await sessions();
      const otherToken = 'o'.repeat(43);
      await db.insert(adminSessions).values({ tokenHash: hashToken(otherToken), provider: 'github', providerAccountId: String(OTHER_ADMIN), createdAt: NOW, lastSeenAt: NOW, expiresAt: new Date(NOW.getTime() + 3_600_000) });
      setAdminCookie(null);
      return { mine: mine.tokenHash, other: hashToken(otherToken) };
    }

    it('a new session: the earlier one of this account is gone, only the new one is left; other accounts untouched', async () => {
      const { mine, other } = await earlier();
      await signIn('github', ghProfile());
      const left = (await sessions()).map((r) => r.tokenHash);
      expect(left).not.toContain(mine);
      expect(left).toContain(other);
      expect(left.sort()).toEqual([hashToken(jar.session!), other].sort());
    });

    it('refused for two-factor off: the earlier session of this account is gone, none is made; other accounts untouched', async () => {
      const { mine, other } = await earlier();
      await signIn('github', ghProfile({ two_factor_authentication: false }));
      expect(jar.session).toBeNull();
      const left = (await sessions()).map((r) => r.tokenHash);
      expect(left).not.toContain(mine);
      expect(left).toEqual([other]);
    });
  });

  it("a linked account's sign-in: the alert and audit row name the account actually used (its own login), not the account name", async () => {
    // Account name from the GitHub account made first; the admins row is the GitLab account, under another login.
    await db.insert(users).values({ id: 7171, login: 'gh-first', email: 'mixed@example.com', ghCreatedAt: new Date('2018-01-01') });
    await db.insert(providerAccounts).values([
      { userId: 7171, provider: 'github', providerAccountId: '7171', login: 'gh-first', accountCreatedAt: new Date('2018-01-01') },
      { userId: 7171, provider: 'gitlab', providerAccountId: '7272', login: 'lab-second', accountCreatedAt: new Date('2018-01-01') },
    ]);
    await addAdminRow(db, 7171, 'gitlab', '7272');
    const token = await signIn('gitlab', { id: 7272, username: 'lab-second', created_at: '2018-01-01T00:00:00Z', two_factor_enabled: true });
    expect(token).toMatchObject({ uid: 7171, login: 'gh-first', provider: 'gitlab' });
    expect(mailer.sent.map((m) => m.subject)).toEqual(['Admin sign-in to Podu at 1 March 2027, 09:30 UTC with GitLab @lab-second']);
    const [row] = await db.select().from(auditLog).where(eq(auditLog.action, 'admin_sign_in'));
    expect(row).toMatchObject({ userId: 7171, actor: '@lab-second', after: { provider: 'gitlab', twoFactor: 'on' } });
  });

  it('an ordinary sign-in (no admin cookie, not in admins) writes no admin cookie at all', async () => {
    jar.hint = 'left-alone';
    await signIn('github', { id: 6001, login: 'plain', created_at: '2018-01-01T00:00:00Z', two_factor_authentication: false });
    expect(jar).toEqual({ session: null, hint: 'left-alone' });
    expect(await sessions()).toEqual([]);
    expect(mailer.sent.filter((m) => m.to === 'hello@podu.dev')).toEqual([]);
  });

  it('a new GitLab account with an unconfirmed email goes back to plain /signin, the reason in the notice, no session', async () => {
    const acc = account('gitlab', '9951');
    const profile = { id: 9951, username: 'noconfirm', created_at: '2018-01-01T00:00:00Z', email: 'noconfirm@example.com', confirmed_at: null };
    const notices: string[] = [];
    const notice = async (c: string) => void notices.push(c);
    expect(await signInCallback({ deps, fetchFn: emails, env: GITLAB_ON, notice }, acc, profile)).toBe('/signin');
    expect(notices).toEqual(['NoVerifiedEmail']);
    // A notice that can't be written still ends on /signin.
    const failing = async () => { throw new Error('no request'); };
    expect(await signInCallback({ deps, fetchFn: emails, env: GITLAB_ON, notice: failing }, account('gitlab', '9951'), profile)).toBe('/signin');
    // The page it was headed for comes back as the callbackUrl, so the next sign-in lands there.
    const destination = async () => '/pods/foo';
    expect(await signInCallback({ deps, fetchFn: emails, env: GITLAB_ON, notice, destination }, account('gitlab', '9951'), profile)).toBe('/signin?callbackUrl=%2Fpods%2Ffoo');
    expect(await jwtCallback(() => db, { sub: '9951' }, acc)).toBeNull();
  });

  it('a refused sign-in or a jwt that issued no session makes no admin session', async () => {
    // The profile is not the account Auth.js signed in: signIn refuses.
    const acc = account('github', '999');
    expect(await signInCallback({ deps, fetchFn: emails, env: {} }, acc, ghProfile())).toBe(false);
    await signInEvent(deps, acc);
    // signIn resolved, but the signIn event fires without the jwt having issued this account.
    const acc2 = account('github', String(OWNER_ID));
    expect(await signInCallback({ deps, fetchFn: emails, env: {} }, acc2, ghProfile())).toBe(true);
    await signInEvent(deps, acc2);
    expect(await sessions()).toEqual([]);
    expect(jar.session).toBeNull();
  });
});

describe('sign-out', () => {
  it('deletes the admin session row and clears both cookies before signing out', async () => {
    await signIn('github', ghProfile());
    expect(await sessions()).toHaveLength(1);
    jar.hint = 'x';
    h.signOut.mockImplementation(async () => {
      // By the time Auth.js signs out, the admin session is gone.
      expect(await sessions()).toEqual([]);
    });
    await signOutAction();
    expect(h.signOut).toHaveBeenCalledWith({ redirectTo: '/signin' });
    expect(await sessions()).toEqual([]);
    expect(jar.session).toBeNull();
    expect(jar.hint).toBeNull();
  });

  it('the Auth.js config wires both events: signIn makes the admin session, signOut (the /api/auth/signout route) ends it', async () => {
    const config = authConfig();
    const acc = account('github', String(OWNER_ID));
    expect(await signInCallback({ deps, fetchFn: emails, env: {} }, acc, ghProfile())).toBe(true);
    expect(await jwtCallback(() => db, {}, acc)).not.toBeNull();
    await config.events!.signIn!({ user: {}, account: acc });
    expect(await sessions()).toHaveLength(1);
    expect(jar.session).not.toBeNull();
    await config.events!.signOut!({ token: null });
    expect(await sessions()).toEqual([]);
    expect(jar.session).toBeNull();
  });
});
