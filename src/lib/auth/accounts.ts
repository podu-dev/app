import { and, asc, eq, sql } from 'drizzle-orm';
import { providerAccounts, users } from '@/db/schema';
import { rowsOf } from '@/lib/backup/tables';
import { notifyUser } from '@/lib/mail/notify';
import { providerLinked } from '@/lib/mail/templates';
import type { Deps } from '@/lib/pods/service';
import { isProviderAccountId, PROVIDER_LABELS, type ProviderId } from './provider-ids';
import type { VerifiedAccount } from './providers';

export type ResolvedAccount = { userId: number; provider: ProviderId; providerAccountId: string; login: string };
export type SignInRefusal = { refused: 'NoVerifiedEmail' };
type AccountDeps = Pick<Deps, 'db' | 'mailer' | 'now'>;
type Outcome = { userId: number; login: string; linkedMailTo?: string | null };
const NO_VERIFIED_EMAIL: SignInRefusal = { refused: 'NoVerifiedEmail' };
const VERIFIED_EMAIL_INDEX = 'users_verified_email_uniq';

const verifiedEmailSet = (email: string | null) => (email ? { email, emailVerified: true } : {});

const LINKABLE_EMAIL = /^[\x21-\x7e]+$/;
const isLinkableEmail = (email: string): boolean => LINKABLE_EMAIL.test(email) && email.split('@').length === 2;

const foldedEmail = sql`translate(${users.email}, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz')`;
const LINKABLE_SQL = sql.raw(`'^[!-?A-~]*@[!-?A-~]*$'`);
const asciiLower = (s: string) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());

const valid = (v: VerifiedAccount | null | undefined): v is VerifiedAccount =>
  !!v && isProviderAccountId(v.providerAccountId) && typeof v.login === 'string' && v.login.trim() !== '' && v.accountCreatedAt instanceof Date && !Number.isNaN(v.accountCreatedAt.getTime());

export async function resolveSignIn(deps: AccountDeps, provider: ProviderId, verified: VerifiedAccount | null | undefined): Promise<ResolvedAccount | null> {
  const r = await signInOutcome(deps, provider, verified);
  return r && 'userId' in r ? r : null;
}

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
      if (matches.length > 1) return null;
      if (matches.length === 1) {
        const [u] = matches;
        await tx.insert(providerAccounts).values({ ...account, userId: u.id });
        await tx.update(users).set({ lastLoginAt: now, ghCreatedAt: oldestAccountDate(u.id) }).where(eq(users.id, u.id));
        return { userId: u.id, login: u.login, linkedMailTo: u.email };
      }
    }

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

const oldestAccountDate = (userId: number) =>
  sql`(select min(${providerAccounts.accountCreatedAt}) from ${providerAccounts} where ${providerAccounts.userId} = ${userId})`;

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

export async function legacyGithubAccount(db: AccountDeps['db'], uid: number): Promise<boolean> {
  if (!Number.isSafeInteger(uid) || uid <= 0) return false;
  const [row] = await db
    .select({ id: providerAccounts.id })
    .from(providerAccounts)
    .where(and(eq(providerAccounts.provider, 'github'), eq(providerAccounts.providerAccountId, String(uid)), eq(providerAccounts.userId, uid)));
  return !!row;
}
