/**
 * Linking and rows written before provider accounts existed.
 *
 * 1. Emails stored before migration 0013 were never checked for verification: the GitHub-only sign-in stored Auth.js's
 *    GitHub profile email, which falls back to the PRIMARY email from /user/emails without looking at `verified` (and to
 *    emails[0] when none is primary): node_modules/@auth/core/providers/github.js. Linking a verified provider email to
 *    such a row would let whoever planted the address on their own GitHub account receive the victim's later GitLab
 *    sign-in (and every pod the victim then claims).
 * 2. A user row written by the GitHub-only sign-in after the migration ran but before the new code was deployed (the
 *    ship order is migration first, then the code) has no provider_accounts row; its GitHub account must still sign in.
 */
import { describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { createTestDbAt } from '../helpers/db';
import { providerAccounts, users } from '@/db/schema';
import { resolveSignIn } from '@/lib/auth/accounts';
import type { VerifiedAccount } from '@/lib/auth/providers';
import { RecordingMailer } from '@/lib/mail/types';

vi.mock('@/auth', () => ({ auth: async () => null }));

const NOW = new Date('2027-03-01T12:00:00Z');
const acct = (over: Partial<VerifiedAccount>): VerifiedAccount => ({
  providerAccountId: '1',
  login: 'x',
  accountCreatedAt: new Date('2020-01-01T00:00:00Z'),
  verifiedEmail: null,
  emailUnknown: false,
  extra: {},
  ...over,
});

describe('linking never trusts an email stored before emails were verified', () => {
  it("a victim's first GitLab sign-in is not attached to an attacker's legacy row carrying the victim's address", async () => {
    const at = await createTestDbAt(12);
    // The attacker signed in under the old code with an unverified primary email victim@corp.example on GitHub.
    await at.client.query(`insert into users (id, login, email, gh_created_at) values (4242, 'mallory', 'victim@corp.example', '2019-01-01')`);
    await at.migrateRest();
    const deps = { db: at.db, mailer: new RecordingMailer(), now: () => NOW };

    // The victim owns victim@corp.example (GitLab confirmed it) and signs in to Podu for the first time.
    const r = await resolveSignIn(deps, 'gitlab', acct({ providerAccountId: '777', login: 'victim', verifiedEmail: 'victim@corp.example' }));

    expect(r).not.toBeNull();
    expect(r!.userId, "the victim's sign-in landed in the attacker's account").not.toBe(4242);
  });
});

describe('a user made by the old code between the migration and the deploy can still sign in', () => {
  it('a GitHub users row without its provider row (written after the backfill) is adopted, not refused', async () => {
    const at = await createTestDbAt(12);
    await at.migrateRest();
    // The old upsert (still deployed) makes this row after migration 0013 ran: no provider_accounts row.
    await at.client.query(`insert into users (id, login, email, gh_created_at) values (5150, 'early', 'early@example.com', '2019-01-01')`);
    const deps = { db: at.db, mailer: new RecordingMailer(), now: () => NOW };

    const r = await resolveSignIn(deps, 'github', acct({ providerAccountId: '5150', login: 'early', verifiedEmail: 'early@example.com' }));

    expect(r, 'the GitHub account that made this user is refused for good').toMatchObject({ userId: 5150, provider: 'github' });
    expect(await at.db.select().from(providerAccounts).where(eq(providerAccounts.userId, 5150))).toHaveLength(1);
    expect(await at.db.select({ id: users.id }).from(users)).toHaveLength(1);
  });
});

/** A database at migration 13 with legacy rows (written before email_verified existed), then migrated as a deploy would. */
async function legacyDb(rows: [id: number, login: string, email: string | null][]) {
  const at = await createTestDbAt(13);
  for (const [id, login, email] of rows) {
    await at.client.query(`insert into users (id, login, email, gh_created_at) values ($1, $2, $3, '2019-01-01')`, [id, login, email]);
    await at.client.query(`insert into provider_accounts (user_id, provider, provider_account_id, login, account_created_at) values ($1, 'github', $2, $3, '2019-01-01')`, [id, String(id), login]);
  }
  await at.migrateRest();
  const deps = { db: at.db, mailer: new RecordingMailer(), now: () => NOW };
  const row = async (id: number) => (await at.db.select().from(users).where(eq(users.id, id)))[0];
  const accounts = async (id: number) => (await at.db.select().from(providerAccounts).where(eq(providerAccounts.userId, id))).map((a) => a.provider).sort();
  return { db: at.db, deps, row, accounts };
}

describe('users.email_verified: set only from a provider-verified email', () => {
  it('a legacy row becomes linkable once its own GitHub account signs in with a verified primary email', async () => {
    const t = await legacyDb([[6001, 'olive', 'Olive@Example.com']]);
    expect(await t.row(6001)).toMatchObject({ email: 'Olive@Example.com', emailVerified: false });

    // GitHub sign-in without a verified primary email: nothing about the email changes.
    await resolveSignIn(t.deps, 'github', acct({ providerAccountId: '6001', login: 'olive', verifiedEmail: null }));
    expect(await t.row(6001)).toMatchObject({ email: 'Olive@Example.com', emailVerified: false });

    // With a verified primary email: written and marked verified.
    await resolveSignIn(t.deps, 'github', acct({ providerAccountId: '6001', login: 'olive', verifiedEmail: 'olive@example.com' }));
    expect(await t.row(6001)).toMatchObject({ email: 'olive@example.com', emailVerified: true });

    const r = await resolveSignIn(t.deps, 'gitlab', acct({ providerAccountId: '9001', login: 'olive-gl', verifiedEmail: 'OLIVE@example.com' }));
    expect(r).toMatchObject({ userId: 6001, provider: 'gitlab' });
    expect(await t.accounts(6001)).toEqual(['github', 'gitlab']);
    expect(t.deps.mailer.sent.map((m) => m.to)).toEqual(['olive@example.com']);
  });

  it('a legacy owner whose verified primary email differs replaces the stored one; the old address never links', async () => {
    const t = await legacyDb([[6002, 'pat', 'planted@corp.example']]);
    await resolveSignIn(t.deps, 'github', acct({ providerAccountId: '6002', login: 'pat', verifiedEmail: 'pat@example.com' }));
    expect(await t.row(6002)).toMatchObject({ email: 'pat@example.com', emailVerified: true });
    const r = await resolveSignIn(t.deps, 'gitlab', acct({ providerAccountId: '9002', verifiedEmail: 'planted@corp.example' }));
    expect(r!.userId).not.toBe(6002);
  });

  it('a linked (not creating) account never writes the email or marks it verified', async () => {
    const t = await legacyDb([[6003, 'quinn', 'quinn@example.com']]);
    await t.db.insert(providerAccounts).values({ userId: 6003, provider: 'gitlab', providerAccountId: '9003', login: 'quinn-gl', accountCreatedAt: new Date('2019-01-01') });
    const r = await resolveSignIn(t.deps, 'gitlab', acct({ providerAccountId: '9003', login: 'quinn-gl', verifiedEmail: 'quinn@example.com' }));
    expect(r!.userId).toBe(6003);
    expect(await t.row(6003)).toMatchObject({ email: 'quinn@example.com', emailVerified: false });
  });

  it('a legacy row adopted by its GitHub account (no provider row) is marked verified only with a verified email', async () => {
    const at = await createTestDbAt(13);
    await at.migrateRest();
    await at.client.query(`insert into users (id, login, email, gh_created_at) values (6004, 'rae', 'rae@example.com', '2019-01-01'), (6005, 'sam', 'sam@example.com', '2019-01-01')`);
    const deps = { db: at.db, mailer: new RecordingMailer(), now: () => NOW };
    await resolveSignIn(deps, 'github', acct({ providerAccountId: '6004', login: 'rae', verifiedEmail: 'rae@example.com' }));
    await resolveSignIn(deps, 'github', acct({ providerAccountId: '6005', login: 'sam', verifiedEmail: null }));
    const rows = await at.db.select({ id: users.id, email: users.email, emailVerified: users.emailVerified }).from(users).orderBy(users.id);
    expect(rows).toEqual([
      { id: 6004, email: 'rae@example.com', emailVerified: true },
      { id: 6005, email: 'sam@example.com', emailVerified: false },
    ]);
  });

  it("the victim's new account carries its verified email; the attacker's legacy row stays unverified", async () => {
    const t = await legacyDb([[6006, 'mallory', 'victim2@corp.example']]);
    const r = await resolveSignIn(t.deps, 'gitlab', acct({ providerAccountId: '9006', login: 'victim2', verifiedEmail: 'victim2@corp.example' }));
    expect(r!.userId).not.toBe(6006);
    expect(await t.row(r!.userId)).toMatchObject({ email: 'victim2@corp.example', emailVerified: true });
    expect(await t.row(6006)).toMatchObject({ emailVerified: false });
    expect(t.deps.mailer.sent).toEqual([]);
    // The victim's later sign-ins through another account link to the victim, not to the attacker.
    const again = await resolveSignIn(t.deps, 'gitlab', acct({ providerAccountId: '9106', login: 'victim2-g', verifiedEmail: 'Victim2@corp.example' }));
    expect(again!.userId).toBe(r!.userId);
  });
});

describe('only plain ASCII emails link', () => {
  const KELVIN = 'K'; // KELVIN SIGN: Unicode case folding turns it into "k"

  it('a verified email with the Kelvin sign never links to the ASCII address, and the reverse', async () => {
    const t = await legacyDb([]);
    const kim = await resolveSignIn(t.deps, 'github', acct({ providerAccountId: '7001', login: 'kim', verifiedEmail: 'kim@example.com' }));
    expect(await t.row(kim!.userId)).toMatchObject({ emailVerified: true });

    const k1 = await resolveSignIn(t.deps, 'gitlab', acct({ providerAccountId: '9007', login: 'k1', verifiedEmail: `${KELVIN}im@example.com` }));
    expect(k1!.userId).not.toBe(kim!.userId);
    // Still signs in as a new user, with its own verified (non-ASCII) email.
    expect(await t.row(k1!.userId)).toMatchObject({ email: `${KELVIN}im@example.com`, emailVerified: true });

    // A stored verified non-ASCII email never matches an ASCII one either, nor an identical non-ASCII one.
    const k2 = await resolveSignIn(t.deps, 'gitlab', acct({ providerAccountId: '9008', login: 'k2', verifiedEmail: 'KIM@example.com' }));
    expect(k2!.userId).toBe(kim!.userId); // the ASCII user, by ASCII case folding only
    const k3 = await resolveSignIn(t.deps, 'gitlab', acct({ providerAccountId: '9009', login: 'k3', verifiedEmail: `${KELVIN}im@example.com` }));
    expect([kim!.userId, k1!.userId]).not.toContain(k3!.userId);
    expect(await t.accounts(k1!.userId)).toEqual(['gitlab']);
  });

  it('other non-ASCII or malformed verified emails never link', async () => {
    const t = await legacyDb([]);
    const base = await resolveSignIn(t.deps, 'github', acct({ providerAccountId: '7002', login: 'base', verifiedEmail: 'straße@example.com' }));
    const again = await resolveSignIn(t.deps, 'gitlab', acct({ providerAccountId: '9010', login: 'again', verifiedEmail: 'straße@example.com' }));
    expect(again!.userId).not.toBe(base!.userId);

    const plain = await resolveSignIn(t.deps, 'github', acct({ providerAccountId: '7003', login: 'plain', verifiedEmail: 'a@b@example.com' }));
    const twin = await resolveSignIn(t.deps, 'gitlab', acct({ providerAccountId: '9011', login: 'twin', verifiedEmail: 'a@b@example.com' }));
    expect(twin!.userId).not.toBe(plain!.userId);
  });
});

describe('migration 0016', () => {
  it("brings each user's 30-day date to the oldest linked account, only ever older", async () => {
    const at = await createTestDbAt(15);
    await at.client.query(`insert into users (id, login, email, email_verified, gh_created_at) values (8001, 'young', 'y@example.com', true, '2026-11-20'), (8002, 'old', 'o@example.com', true, '2015-01-01')`);
    await at.client.query(`insert into provider_accounts (user_id, provider, provider_account_id, login, account_created_at) values
      (8001, 'github', '8001', 'young', '2026-11-20'), (8001, 'gitlab', '9801', 'young-gl', '2018-05-05'),
      (8002, 'github', '8002', 'old', '2020-01-01')`);
    await at.migrateRest();
    const rows = await at.db.select({ id: users.id, at: users.ghCreatedAt }).from(users).orderBy(users.id);
    expect(rows.map((r) => [r.id, r.at.toISOString().slice(0, 10)])).toEqual([
      [8001, '2018-05-05'],
      [8002, '2015-01-01'],
    ]);
  });
});
