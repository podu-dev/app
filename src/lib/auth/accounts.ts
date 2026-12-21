import { and, asc, eq, sql } from 'drizzle-orm';
import { providerAccounts, users } from '@/db/schema';
import { rowsOf } from '@/lib/backup/tables';
import { notifyUser } from '@/lib/mail/notify';
import { providerLinked } from '@/lib/mail/templates';
import type { Deps } from '@/lib/pods/service';
import { isProviderAccountId, PROVIDER_LABELS, type ProviderId } from './provider-ids';
import type { VerifiedAccount } from './providers';

/**
 * Account resolution at sign-in: which Podu user a provider account belongs to. The Podu user id always comes from
 * the database (the provider_accounts row, the linked user, or a new row), never from the provider's profile.
 *
 * 1. The provider account is known: it is that user. Its login and last sign-in are refreshed; the account that made
 *    the user (its oldest provider account) also refreshes the user's login, account date and email (the email only
 *    when the provider says it is verified, and then marked verified; it is never cleared).
 * 2. Otherwise, when the provider gave a verified email and exactly one user has that email marked verified (ASCII
 *    case-insensitive), the provider account is added to that user and the user is mailed. Only an email that Podu
 *    itself wrote from a provider-verified address counts: the GitHub-only sign-in stored the profile email without
 *    checking it, so those rows (users.email_verified false) never match until their own GitHub account signs in again
 *    with a verified primary email. Only plain ASCII emails link (compared with ASCII case folding only), so no Unicode
 *    case folding (such as the Kelvin sign folding to "k") can make two different addresses match. Two or more matches refuse the sign-in: Podu never
 *    picks between users or merges them. Linking writes only the new provider row and the last sign-in time; it never
 *    touches the user's id, ban, pod limit or admin rights.
 * 3. Otherwise a new user, only with a provider-verified email (else refused: NoVerifiedEmail), so every user has one;
 *    users_verified_email_uniq keeps it to one user per email. The 30-day date is the oldest linked account's. A GitHub account keeps its GitHub id as the user id (the ids Podu always used); any other
 *    provider gets the next id from users_local_id_seq (10^15 and up), so a provider's account id is never taken as a
 *    Podu user id.
 *
 * A users row whose id is this GitHub account's id but that has no sign-in account at all (made by the GitHub-only
 * sign-in code before provider accounts existed) is that GitHub account's user: it gets its GitHub account row back.
 *
 * A new account whose email could not be checked (the provider's API failed) is refused, since link or new can't be
 * decided safely; a known account signs in as usual. Banned users may sign in (to see My Pods) through any provider:
 * the ban is on the user, and the pod service refuses their writes. Admin rights are never written here.
 */

export type ResolvedAccount = { userId: number; provider: ProviderId; providerAccountId: string; login: string };
/**
 * A sign-in turned down for a reason the person can fix, shown on /signin through the sign-in notice cookie.
 * NoVerifiedEmail: a new account whose provider has no verified email for it (one account per email needs one).
 */
export type SignInRefusal = { refused: 'NoVerifiedEmail' };
type AccountDeps = Pick<Deps, 'db' | 'mailer' | 'now'>;
type Outcome = { userId: number; login: string; linkedMailTo?: string | null };
const NO_VERIFIED_EMAIL: SignInRefusal = { refused: 'NoVerifiedEmail' };
/** The unique index on verified emails (migration 0016). */
const VERIFIED_EMAIL_INDEX = 'users_verified_email_uniq';

/** The email in the users row, marked verified: only ever written from a provider-verified address. */
const verifiedEmailSet = (email: string | null) => (email ? { email, emailVerified: true } : {});

/** Printable ASCII with exactly one @: the only emails linking compares. */
const LINKABLE_EMAIL = /^[\x21-\x7e]+$/;
const isLinkableEmail = (email: string): boolean => LINKABLE_EMAIL.test(email) && email.split('@').length === 2;

/**
 * ASCII-only lower case, the same in SQL whatever the database's locale (lower() follows the collation). Written as
 * literals, with the same predicate as users_verified_email_uniq, so the email lookups can use that index.
 */
const foldedEmail = sql`translate(${users.email}, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz')`;
const LINKABLE_SQL = sql.raw(`'^[!-?A-~]*@[!-?A-~]*$'`);
const asciiLower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

const valid = (v: VerifiedAccount | null | undefined): v is VerifiedAccount =>
  !!v && isProviderAccountId(v.providerAccountId) && typeof v.login === 'string' && v.login.trim() !== '' && v.accountCreatedAt instanceof Date && !Number.isNaN(v.accountCreatedAt.getTime());

/** The Podu user for this sign-in, or null to refuse it (nothing is written then). */
export async function resolveSignIn(deps: AccountDeps, provider: ProviderId, verified: VerifiedAccount | null | undefined): Promise<ResolvedAccount | null> {
  const r = await signInOutcome(deps, provider, verified);
  return r && 'userId' in r ? r : null;
}

/**
 * resolveSignIn with the reason for a refusal the person can fix. Two first sign-ins with the same email at once: the
 * second one's new user hits the verified-email index, and it is tried once more, when it links to the first.
 */
export async function signInOutcome(deps: AccountDeps, provider: ProviderId, verified: VerifiedAccount | null | undefined): Promise<ResolvedAccount | SignInRefusal | null> {
  try {
    return await resolveOnce(deps, provider, verified);
  } catch (e) {
    if (!isVerifiedEmailClash(e)) throw e;
    return resolveOnce(deps, provider, verified);
  }
}

function isVerifiedEmailClash(e: unknown): boolean {
  for (let x: unknown = e, i = 0; x && typeof x === 'object' && i < 5; x = (x as { cause?: unknown }).cause, i++) {
    const o = x as { code?: unknown; constraint?: unknown; constraint_name?: unknown; message?: unknown };
    if (o.code === '23505' && (o.constraint === VERIFIED_EMAIL_INDEX || o.constraint_name === VERIFIED_EMAIL_INDEX || String(o.message).includes(VERIFIED_EMAIL_INDEX))) return true;
  }
  return false;
}

async function resolveOnce(deps: AccountDeps, provider: ProviderId, verified: VerifiedAccount | null | undefined): Promise<ResolvedAccount | SignInRefusal | null> {
  if (!valid(verified)) return null;
  const v = verified;
  const now = (deps.now ?? (() => new Date()))();
  const pid = v.providerAccountId;

  const outcome = await deps.db.transaction(async (tx): Promise<Outcome | SignInRefusal | null> => {
    const [known] = await tx
      .select({ id: providerAccounts.id, userId: providerAccounts.userId })
      .from(providerAccounts)
      .where(and(eq(providerAccounts.provider, provider), eq(providerAccounts.providerAccountId, pid)))
      .for('update');

    // 1. A known provider account.
    if (known) {
      await tx.update(providerAccounts).set({ login: v.login, accountCreatedAt: v.accountCreatedAt, lastLoginAt: now }).where(eq(providerAccounts.id, known.id));
      const [first] = await tx
        .select({ id: providerAccounts.id })
        .from(providerAccounts)
        .where(eq(providerAccounts.userId, known.userId))
        .orderBy(asc(providerAccounts.id))
        .limit(1);
      const creator = first?.id === known.id;
      const set = creator
        ? { lastLoginAt: now, login: v.login, ...(await freeEmailSet(tx, v.verifiedEmail, known.userId)) }
        : { lastLoginAt: now };
      const [u] = await tx.update(users).set({ ...set, ghCreatedAt: oldestAccountDate(known.userId) }).where(eq(users.id, known.userId)).returning({ login: users.login });
      return u ? { userId: known.userId, login: u.login } : null;
    }

    const account = { provider, providerAccountId: pid, login: v.login, accountCreatedAt: v.accountCreatedAt, createdAt: now, lastLoginAt: now };

    // A users row with this GitHub id but no GitHub account row. Ids below 10^15 are only ever made from a GitHub id,
    // so a row with no sign-in account at all was made by this GitHub account (by the sign-in code that ran before
    // provider accounts existed, after the migration's backfill): it gets its GitHub account row back. A row that
    // already has some other sign-in account is never attached to.
    if (provider === 'github') {
      const [orphan] = await tx.select({ id: users.id }).from(users).where(eq(users.id, Number(pid))).for('update');
      if (orphan) {
        const [other] = await tx.select({ id: providerAccounts.id }).from(providerAccounts).where(eq(providerAccounts.userId, orphan.id)).limit(1);
        if (other) return null;
        await tx.insert(providerAccounts).values({ ...account, userId: orphan.id });
        const set = { lastLoginAt: now, login: v.login, ghCreatedAt: v.accountCreatedAt, ...(await freeEmailSet(tx, v.verifiedEmail, orphan.id)) };
        const [u] = await tx.update(users).set(set).where(eq(users.id, orphan.id)).returning({ login: users.login });
        return u ? { userId: orphan.id, login: u.login } : null;
      }
    }

    if (v.emailUnknown) return null;

    // 2. Link by a verified email that exactly one user has, verified (see the top). Both sides plain ASCII.
    if (v.verifiedEmail && isLinkableEmail(v.verifiedEmail)) {
      const matches = await tx
        .select({ id: users.id, login: users.login, email: users.email })
        .from(users)
        .where(
          and(
            eq(users.emailVerified, true),
            sql`${users.email} ~ ${LINKABLE_SQL}`,
            sql`${foldedEmail} = ${asciiLower(v.verifiedEmail)}`,
          ),
        )
        .limit(2)
        .for('update');
      if (matches.length > 1) return null; // defence only: users_verified_email_uniq allows at most one
      if (matches.length === 1) {
        const [u] = matches;
        await tx.insert(providerAccounts).values({ ...account, userId: u.id });
        await tx.update(users).set({ lastLoginAt: now, ghCreatedAt: oldestAccountDate(u.id) }).where(eq(users.id, u.id));
        return { userId: u.id, login: u.login, linkedMailTo: u.email };
      }
    }

    // 3. A new user, only with a provider-verified email: every user then has one, so any later sign-in with the same
    // email (any provider, in any order) links to it instead of making a second account.
    if (!v.verifiedEmail) return NO_VERIFIED_EMAIL;
    const id = provider === 'github' ? Number(pid) : await nextLocalId(tx);
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    await tx.insert(users).values({ id, login: v.login, email: v.verifiedEmail, emailVerified: !!v.verifiedEmail, ghCreatedAt: v.accountCreatedAt, lastLoginAt: now, createdAt: now });
    await tx.insert(providerAccounts).values({ ...account, userId: id });
    return { userId: id, login: v.login };
  });

  if (!outcome || 'refused' in outcome) return outcome;
  if (outcome.linkedMailTo !== undefined) await notifyUser(deps, outcome.linkedMailTo, providerLinked(PROVIDER_LABELS[provider], v.login, now));
  return { userId: outcome.userId, provider, providerAccountId: pid, login: outcome.login };
}

type Tx = Parameters<Parameters<AccountDeps['db']['transaction']>[0]>[0];

/** The 30-day rule's date: the oldest creation date among the user's sign-in accounts, so linking never makes it newer. */
const oldestAccountDate = (userId: number) =>
  sql`(select min(${providerAccounts.accountCreatedAt}) from ${providerAccounts} where ${providerAccounts.userId} = ${userId})`;

/**
 * verifiedEmailSet, unless another user already holds that email verified: then the stored email stays as it is (one
 * account per verified email; the sign-in itself goes on).
 */
async function freeEmailSet(tx: Tx, email: string | null, userId: number) {
  if (!email) return {};
  if (isLinkableEmail(email)) {
    const [other] = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.emailVerified, true), sql`${users.id} <> ${userId}`, sql`${users.email} ~ ${LINKABLE_SQL}`, sql`${foldedEmail} = ${asciiLower(email)}`))
      .limit(1);
    if (other) return {};
  }
  return verifiedEmailSet(email);
}

async function nextLocalId(tx: Tx): Promise<number> {
  const [row] = rowsOf<{ id: string }>(await tx.execute(sql`select nextval('users_local_id_seq')::text as id`));
  return Number(row?.id);
}

/**
 * For a session made before sessions carried the sign-in account: true when user `uid` has the GitHub account with
 * the same id (every user made through GitHub does). Such a session counts as that GitHub sign-in; any other is ended.
 */
export async function legacyGithubAccount(db: AccountDeps['db'], uid: number): Promise<boolean> {
  if (!Number.isSafeInteger(uid) || uid <= 0) return false;
  const [row] = await db
    .select({ id: providerAccounts.id })
    .from(providerAccounts)
    .where(and(eq(providerAccounts.provider, 'github'), eq(providerAccounts.providerAccountId, String(uid)), eq(providerAccounts.userId, uid)));
  return !!row;
}
