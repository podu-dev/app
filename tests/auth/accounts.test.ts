import { beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import { setAdminCookie } from '../helpers/admin-cookie';
import { addAdminRow, ensureAdminSession } from '../helpers/admins';
import type { Db } from '@/db/client';
import { admins, pods, providerAccounts, USER_LOCAL_ID_START, users } from '@/db/schema';
import { isAdminUser } from '@/lib/admin/guard';
import { legacyGithubAccount, resolveSignIn, signInOutcome, type ResolvedAccount } from '@/lib/auth/accounts';
import type { VerifiedAccount } from '@/lib/auth/providers';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { RecordingMailer, type Mailer } from '@/lib/mail/types';
import { listMyPods } from '@/lib/pods/queries';
import { claimPod, LIMITS, type Deps, type SignedInUser } from '@/lib/pods/service';

vi.mock('@/auth', () => ({ auth: async () => null }));

const NOW = new Date('2027-03-01T12:34:00Z');
const DAY = 86_400_000;
const OWNER_ID = 108043975;
let db: Db;
let mailer: RecordingMailer;
let seq = 0;

const deps = (m: Mailer = mailer): Deps => ({ db, dns: new FakeDnsProvider(), mailer: m, now: () => NOW });
const acct = (over: Partial<VerifiedAccount> = {}): VerifiedAccount => ({
  providerAccountId: String(500_000 + ++seq),
  login: `login${seq}`,
  accountCreatedAt: new Date('2020-01-01T00:00:00Z'),
  verifiedEmail: null,
  emailUnknown: false,
  extra: {},
  ...over,
});
const userRow = async (id: number) => (await db.select().from(users).where(eq(users.id, id)))[0];
const accountsOf = async (id: number) => db.select().from(providerAccounts).where(eq(providerAccounts.userId, id)).orderBy(providerAccounts.id);
const userCount = async () => (await db.select({ id: users.id }).from(users)).length;
const asSession = (r: ResolvedAccount): SignedInUser => ({ id: r.userId, login: r.login, provider: r.provider, providerAccountId: r.providerAccountId });

/**
 * A user made by a GitHub sign-in, as every existing user is after the backfill. Its email was written from a verified
 * address (email_verified), unless `over` says otherwise (tests/security/linking-legacy.test.ts covers unverified rows).
 */
async function githubUser(id: number, email: string | null, over: Partial<typeof users.$inferInsert> = {}) {
  await db.insert(users).values({ id, login: `gh${id}`, email, emailVerified: email !== null, ghCreatedAt: new Date('2019-01-01T00:00:00Z'), ...over });
  await db.insert(providerAccounts).values({ userId: id, provider: 'github', providerAccountId: String(id), login: `gh${id}`, accountCreatedAt: new Date('2019-01-01T00:00:00Z') });
}

beforeAll(async () => {
  db = await createTestDb();
  mailer = new RecordingMailer();
  // The owner: GitHub 108043975, in admins for that GitHub account only.
  await githubUser(OWNER_ID, 'owner@example.com', { podLimit: 50, podLimitReason: 'owner' });
  await addAdminRow(db, OWNER_ID, 'github', String(OWNER_ID));
});

describe('resolveSignIn: new users', () => {
  it('a new GitHub user keeps its GitHub id as the user id', async () => {
    const v = acct({ providerAccountId: '7001', login: 'newgh', verifiedEmail: 'newgh@example.com' });
    const r = await resolveSignIn(deps(), 'github', v);
    expect(r).toEqual({ userId: 7001, provider: 'github', providerAccountId: '7001', login: 'newgh' });
    expect(await userRow(7001)).toMatchObject({ login: 'newgh', email: 'newgh@example.com', emailVerified: true, ghCreatedAt: v.accountCreatedAt, lastLoginAt: NOW, isAdmin: false });
    expect(await accountsOf(7001)).toMatchObject([{ provider: 'github', providerAccountId: '7001', login: 'newgh', accountCreatedAt: v.accountCreatedAt, lastLoginAt: NOW }]);
  });

  it('a new GitLab user gets an id from the local sequence (10^15 and up), its account date and verified email', async () => {
    const created = new Date('2026-01-02T00:00:00Z');
    const r = await resolveSignIn(deps(), 'gitlab', acct({ providerAccountId: '9001', login: 'gluser', accountCreatedAt: created, verifiedEmail: 'gl@example.com' }));
    expect(r?.userId).toBeGreaterThanOrEqual(USER_LOCAL_ID_START);
    expect(r).toMatchObject({ provider: 'gitlab', providerAccountId: '9001', login: 'gluser' });
    expect(await userRow(r!.userId)).toMatchObject({ login: 'gluser', email: 'gl@example.com', emailVerified: true, ghCreatedAt: created, isAdmin: false });
    expect(await accountsOf(r!.userId)).toMatchObject([{ provider: 'gitlab', providerAccountId: '9001', login: 'gluser' }]);
    expect(await userRow(9001)).toBeUndefined();
  });

  it('a GitLab account whose id equals the owner GitHub id is a separate user, never the owner and never admin', async () => {
    const before = await userRow(OWNER_ID);
    const r = await resolveSignIn(deps(), 'gitlab', acct({ providerAccountId: String(OWNER_ID), login: 'impostor', verifiedEmail: 'impostor@example.com' }));
    expect(r).not.toBeNull();
    expect(r!.userId).not.toBe(OWNER_ID);
    expect(r!.userId).toBeGreaterThanOrEqual(USER_LOCAL_ID_START);
    expect(await isAdminUser(deps(), asSession(r!))).toBe(false);
    // Even a session claiming the owner's user id through that GitLab account is no admin.
    expect(await isAdminUser(deps(), { ...asSession(r!), id: OWNER_ID })).toBe(false);
    expect(await userRow(OWNER_ID)).toEqual(before);
    expect(await accountsOf(OWNER_ID)).toHaveLength(1);
  });

  it('two people with different emails stay apart', async () => {
    const a = await resolveSignIn(deps(), 'github', acct({ providerAccountId: '7101', verifiedEmail: 'ann@example.com' }));
    const b = await resolveSignIn(deps(), 'gitlab', acct({ verifiedEmail: 'ben@example.com' }));
    expect(a!.userId).toBe(7101);
    expect(b!.userId).not.toBe(a!.userId);
    expect(await accountsOf(7101)).toHaveLength(1);
    expect(await accountsOf(b!.userId)).toHaveLength(1);
  });

  it('a new account without a verified email is refused (NoVerifiedEmail) and nothing is written', async () => {
    const n = await userCount();
    expect(await signInOutcome(deps(), 'gitlab', acct({ verifiedEmail: null }))).toEqual({ refused: 'NoVerifiedEmail' });
    expect(await signInOutcome(deps(), 'github', acct({ providerAccountId: '7099', verifiedEmail: null }))).toEqual({ refused: 'NoVerifiedEmail' });
    expect(await userCount()).toBe(n);
  });

  it('a new account whose email could not be checked is refused and nothing is written', async () => {
    await githubUser(7201, 'known@example.com');
    const n = await userCount();
    expect(await resolveSignIn(deps(), 'github', acct({ providerAccountId: '7202', emailUnknown: true }))).toBeNull();
    expect(await resolveSignIn(deps(), 'gitlab', acct({ emailUnknown: true }))).toBeNull();
    expect(await userCount()).toBe(n);
  });

  it('a users row with the GitHub id and another sign-in account but no GitHub account row is never attached to', async () => {
    await db.insert(users).values({ id: 7301, login: 'orphan', ghCreatedAt: new Date('2019-01-01') });
    await db.insert(providerAccounts).values({ userId: 7301, provider: 'gitlab', providerAccountId: '7301', login: 'orphan-gl', accountCreatedAt: new Date('2019-01-01') });
    expect(await resolveSignIn(deps(), 'github', acct({ providerAccountId: '7301', login: 'someone' }))).toBeNull();
    expect((await accountsOf(7301)).map((a) => a.provider)).toEqual(['gitlab']);
    expect((await userRow(7301)).login).toBe('orphan');
  });

  it('a users row with the GitHub id and no sign-in account at all (made by the old sign-in code) is adopted by that GitHub account', async () => {
    await db.insert(users).values({ id: 7302, login: 'early', ghCreatedAt: new Date('2019-01-01'), podLimit: 7, podLimitReason: 'kept' });
    const n = await userCount();
    const r = await resolveSignIn(deps(), 'github', acct({ providerAccountId: '7302', login: 'early', emailUnknown: true }));
    expect(r).toMatchObject({ userId: 7302, provider: 'github', providerAccountId: '7302' });
    expect((await accountsOf(7302)).map((a) => [a.provider, a.providerAccountId])).toEqual([['github', '7302']]);
    expect(await userCount()).toBe(n);
    expect(await resolveSignIn(deps(), 'gitlab', acct({ providerAccountId: '7302', login: 'other' }))).not.toMatchObject({ userId: 7302 });
    expect((await userRow(7302)).podLimit).toBe(7);
  });

  it.each([
    ['null', null],
    ['an empty account id', { providerAccountId: '' }],
    ['a non-numeric account id', { providerAccountId: '12a' }],
    ['a zero account id', { providerAccountId: '0' }],
    ['no login', { login: ' ' }],
    ['a bad date', { accountCreatedAt: new Date('x') }],
  ])('refuses %s and writes nothing', async (_l, over) => {
    const n = await userCount();
    expect(await resolveSignIn(deps(), 'gitlab', over === null ? null : acct(over as Partial<VerifiedAccount>))).toBeNull();
    expect(await userCount()).toBe(n);
  });
});

describe('resolveSignIn: linking by verified email', () => {
  it('a GitLab account with the verified email of a GitHub user is linked: same user, same pods, a mail to the owner', async () => {
    await githubUser(7401, 'Alice@Example.com');
    await db.insert(pods).values({ name: 'alice-pod', userId: 7401, host: 'vercel', records: { '@': { CNAME: 'cname.vercel-dns.com' } }, status: 'active' });
    const n = await userCount();
    mailer.sent = [];
    const r = await resolveSignIn(deps(), 'gitlab', acct({ providerAccountId: '9401', login: 'alice-gl', verifiedEmail: 'alice@example.COM' }));
    expect(r).toEqual({ userId: 7401, provider: 'gitlab', providerAccountId: '9401', login: 'gh7401' });
    expect(await userCount()).toBe(n);
    expect((await accountsOf(7401)).map((a) => [a.provider, a.providerAccountId, a.login])).toEqual([
      ['github', '7401', 'gh7401'],
      ['gitlab', '9401', 'alice-gl'],
    ]);
    expect((await listMyPods(deps(), asSession(r!))).map((p) => p.name)).toEqual(['alice-pod']);
    // The user's own login and email stay; the link is mailed to the account's address.
    expect(await userRow(7401)).toMatchObject({ login: 'gh7401', email: 'Alice@Example.com', lastLoginAt: NOW });
    expect(mailer.sent).toHaveLength(1);
    const m = mailer.sent[0];
    expect(m.to).toBe('Alice@Example.com');
    expect(m.subject).toBe('GitLab was linked to your Podu account');
    expect(m.text).toContain('@alice-gl');
    expect(m.text).toContain('1 March 2027, 12:34 UTC');
    expect(m.text).toContain("If this wasn't you, write to security@podu.dev");
    expect(m.html).toContain('security@podu.dev');
  });

  it('a second sign-in through the linked account is no new link and no new mail', async () => {
    mailer.sent = [];
    const r = await resolveSignIn(deps(), 'gitlab', acct({ providerAccountId: '9401', login: 'alice-gl2', verifiedEmail: 'alice@example.com' }));
    expect(r?.userId).toBe(7401);
    expect(mailer.sent).toHaveLength(0);
    const rows = await accountsOf(7401);
    expect(rows).toHaveLength(2);
    expect(rows[1].login).toBe('alice-gl2');
    // A linked account never renames the user.
    expect((await userRow(7401)).login).toBe('gh7401');
  });

  it('an unconfirmed GitLab email (no verified email) never links and makes no account', async () => {
    await githubUser(7501, 'carol@example.com');
    const r = await signInOutcome(deps(), 'gitlab', acct({ verifiedEmail: null }));
    expect(r).toEqual({ refused: 'NoVerifiedEmail' });
    expect(await accountsOf(7501)).toHaveLength(1);
  });

  it('a GitHub sign-in without a verified primary email never links, even if the profile email matches', async () => {
    await githubUser(7601, 'dave@example.com');
    const r = await signInOutcome(deps(), 'github', acct({ providerAccountId: '7602', verifiedEmail: null }));
    expect(r).toEqual({ refused: 'NoVerifiedEmail' });
    expect(await accountsOf(7601)).toHaveLength(1);
  });

  // Two users with the same verified email can no longer be stored (users_verified_email_uniq, tested below), so the
  // resolver's "two matches: refuse" branch is a defence only.

  it('linking leaves admins, the pod limit, the ban and the id alone', async () => {
    await githubUser(7801, 'eve@example.com', { podLimit: 9, podLimitReason: 'school', bannedAt: new Date('2027-01-01'), banReason: 'spam' });
    const before = await userRow(7801);
    const adminsBefore = await db.select().from(admins);
    const r = await resolveSignIn(deps(), 'gitlab', acct({ verifiedEmail: 'eve@example.com' }));
    expect(r!.userId).toBe(7801);
    expect(await userRow(7801)).toEqual({ ...before, lastLoginAt: NOW });
    expect(await db.select().from(admins)).toEqual(adminsBefore);
  });

  it('the owner signing in with a linked GitLab account is the same user but not an admin; through GitHub, an admin', async () => {
    const before = await userRow(OWNER_ID);
    const gl = await resolveSignIn(deps(), 'gitlab', acct({ providerAccountId: '9901', login: 'owner-gl', verifiedEmail: 'OWNER@example.com' }));
    expect(gl!.userId).toBe(OWNER_ID);
    expect(await isAdminUser(deps(), asSession(gl!))).toBe(false);
    const gh = await resolveSignIn(deps(), 'github', acct({ providerAccountId: String(OWNER_ID), login: 'gh108043975', verifiedEmail: 'owner@example.com' }));
    expect(gh).toMatchObject({ userId: OWNER_ID, provider: 'github', providerAccountId: String(OWNER_ID) });
    // The admins row alone is not enough: Admin also needs a live admin session for that account.
    expect(await isAdminUser(deps(), asSession(gh!))).toBe(false);
    await ensureAdminSession(db, OWNER_ID);
    expect(await isAdminUser(deps(), asSession(gh!))).toBe(true);
    expect(await isAdminUser(deps(), asSession(gl!))).toBe(false);
    setAdminCookie(null);
    expect(await userRow(OWNER_ID)).toMatchObject({ podLimit: before.podLimit, podLimitReason: before.podLimitReason, bannedAt: null, isAdmin: false });
    expect(await db.select().from(admins)).toHaveLength(1);
  });

  it('a mail failure never fails the sign-in', async () => {
    await githubUser(7901, 'fay@example.com');
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const broken: Mailer = {
      send: async () => {
        throw new Error('smtp down');
      },
    };
    const r = await resolveSignIn(deps(broken), 'gitlab', acct({ verifiedEmail: 'fay@example.com' }));
    expect(r?.userId).toBe(7901);
    expect(await accountsOf(7901)).toHaveLength(2);
    spy.mockRestore();
  });
});

describe('resolveSignIn: known accounts', () => {
  it('the account that made the user refreshes its login, date and email (never clearing it)', async () => {
    await githubUser(8001, 'gus@example.com');
    const created = new Date('2018-05-05T00:00:00Z');
    await resolveSignIn(deps(), 'github', acct({ providerAccountId: '8001', login: 'gus-renamed', accountCreatedAt: created, verifiedEmail: null }));
    expect(await userRow(8001)).toMatchObject({ login: 'gus-renamed', ghCreatedAt: created, email: 'gus@example.com', lastLoginAt: NOW });
    await resolveSignIn(deps(), 'github', acct({ providerAccountId: '8001', login: 'gus-renamed', accountCreatedAt: created, verifiedEmail: 'new-gus@example.com' }));
    expect((await userRow(8001)).email).toBe('new-gus@example.com');
    expect((await accountsOf(8001))[0]).toMatchObject({ login: 'gus-renamed', lastLoginAt: NOW });
  });

  it('a known account signs in even when its email could not be checked', async () => {
    const r = await resolveSignIn(deps(), 'github', acct({ providerAccountId: '8001', login: 'gus-renamed', emailUnknown: true }));
    expect(r?.userId).toBe(8001);
  });

  it('a banned user may still sign in through any provider and stays banned', async () => {
    const bannedAt = new Date('2027-02-01T00:00:00Z');
    await githubUser(8101, 'hal@example.com', { bannedAt, banReason: 'abuse' });
    const gh = await resolveSignIn(deps(), 'github', acct({ providerAccountId: '8101', login: 'hal' }));
    const gl = await resolveSignIn(deps(), 'gitlab', acct({ verifiedEmail: 'hal@example.com' }));
    expect(gh!.userId).toBe(8101);
    expect(gl!.userId).toBe(8101);
    expect(await userRow(8101)).toMatchObject({ bannedAt, banReason: 'abuse' });
    for (const r of [gh!, gl!]) expect(await claimPod(deps(), asSession(r), { name: `hal-${r.provider}` })).toMatchObject({ ok: false, status: 403 });
  });
});

describe('the 30-day rule for every provider', () => {
  it('a new GitLab user with a 10-day-old account cannot claim; with a 40-day-old account can', async () => {
    expect(LIMITS.minAccountAgeDays).toBe(30);
    const young = await resolveSignIn(deps(), 'gitlab', acct({ accountCreatedAt: new Date(NOW.getTime() - 10 * DAY), verifiedEmail: 'young@example.com' }));
    const old = await resolveSignIn(deps(), 'gitlab', acct({ accountCreatedAt: new Date(NOW.getTime() - 40 * DAY), verifiedEmail: 'old@example.com' }));
    expect(await claimPod(deps(), asSession(young!), { name: 'young-gl' })).toMatchObject({ ok: false, status: 403 });
    expect(await claimPod(deps(), asSession(old!), { name: 'old-gl' })).toMatchObject({ ok: true });
  });
});

describe('one account per verified email, whatever the sign-in order', () => {
  it('GitLab first, then GitHub with the same email: one user, both accounts', async () => {
    const gl = await resolveSignIn(deps(), 'gitlab', acct({ verifiedEmail: 'order@example.com' }));
    const gh = await resolveSignIn(deps(), 'github', acct({ providerAccountId: '9301', verifiedEmail: 'Order@Example.com' }));
    expect(gh).toMatchObject({ userId: gl!.userId, provider: 'github' });
    expect((await accountsOf(gl!.userId)).map((a) => a.provider)).toEqual(['gitlab', 'github']);
  });

  it('the database refuses a second user with the same verified email (ASCII case folded)', async () => {
    await githubUser(9311, 'dup@example.com');
    await expect(
      db.insert(users).values({ id: 9312, login: 'dup2', email: 'DUP@example.com', emailVerified: true, ghCreatedAt: NOW }),
    ).rejects.toThrow();
    // An unverified copy is still allowed (legacy rows), and so is the same email on a non-ASCII address pair.
    await db.insert(users).values({ id: 9313, login: 'dup3', email: 'dup@example.com', emailVerified: false, ghCreatedAt: NOW });
  });

  it("refreshing a known account's email never takes another user's verified email (the sign-in still works)", async () => {
    await githubUser(9321, 'taken@example.com');
    await githubUser(9322, 'mine@example.com');
    const r = await resolveSignIn(deps(), 'github', acct({ providerAccountId: '9322', login: 'gh9322', verifiedEmail: 'TAKEN@example.com' }));
    expect(r).toMatchObject({ userId: 9322 });
    expect(await userRow(9322)).toMatchObject({ email: 'mine@example.com', emailVerified: true });
  });

  it('two first sign-ins with the same email at once end as one user', async () => {
    const [a, b] = await Promise.all([
      resolveSignIn(deps(), 'gitlab', acct({ verifiedEmail: 'race@example.com' })),
      resolveSignIn(deps(), 'github', acct({ providerAccountId: '9331', verifiedEmail: 'race@example.com' })),
    ]);
    expect(a!.userId).toBe(b!.userId);
  });
});

describe('the account date is the oldest linked account', () => {
  it('linking an older GitLab account makes the user old enough; linking a younger one never makes it younger', async () => {
    const young = new Date(NOW.getTime() - 5 * DAY);
    const old = new Date(NOW.getTime() - 400 * DAY);
    const gh = await resolveSignIn(deps(), 'github', acct({ providerAccountId: '9401', accountCreatedAt: young, verifiedEmail: 'age@example.com' }));
    const id = gh!.userId;
    expect((await userRow(id)).ghCreatedAt).toEqual(young);
    await resolveSignIn(deps(), 'gitlab', acct({ accountCreatedAt: old, verifiedEmail: 'age@example.com' }));
    expect((await userRow(id)).ghCreatedAt).toEqual(old);
    // The GitHub account signs in again: the date stays the oldest.
    await resolveSignIn(deps(), 'github', acct({ providerAccountId: '9401', accountCreatedAt: young, verifiedEmail: 'age@example.com' }));
    expect((await userRow(id)).ghCreatedAt).toEqual(old);
    expect(await claimPod(deps(), asSession(gh!), { name: 'age-ok' })).toMatchObject({ ok: true });
  });
});

describe('is_admin is never written', () => {
  it('no user has is_admin set after every sign-in above', async () => {
    expect(await userCount()).toBeGreaterThan(10);
    expect(await db.select({ id: users.id }).from(users).where(eq(users.isAdmin, true))).toEqual([]);
  });
});

describe('legacyGithubAccount', () => {
  it('true only for a user whose GitHub account has the same id', async () => {
    expect(await legacyGithubAccount(db, 8001)).toBe(true);
    expect(await legacyGithubAccount(db, 7301)).toBe(false); // the row with no GitHub account
    const gl = (await db.select().from(providerAccounts).where(eq(providerAccounts.provider, 'gitlab')))[0];
    expect(await legacyGithubAccount(db, gl.userId)).toBe(false);
    expect(await legacyGithubAccount(db, 0)).toBe(false);
    expect(await legacyGithubAccount(db, Number.NaN)).toBe(false);
  });
});
