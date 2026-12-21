import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { hashToken } from '@/lib/admin/session';
import { setAdminCookie } from './admin-cookie';

/**
 * Adds an admins row the only way the database allows: in one transaction that first sets podu.allow_admin_change
 * (the owner's raw-SQL recipe). App code never does this; tests use it to set up an admin.
 */
export async function addAdminRow(db: Db, userId: number, provider: 'github' | 'gitlab' | 'google' = 'github', providerAccountId = String(userId), note = 'test admin') {
  await db.transaction(async (tx) => {
    await tx.execute(sql`set local podu.allow_admin_change = 'on'`);
    await tx.execute(sql`insert into admins (provider, provider_account_id, user_id, note) values (${provider}, ${providerAccountId}, ${userId}, ${note})`);
  });
}

/**
 * Empties tables between tests. TRUNCATE ... CASCADE reaches admins through its key to users, and the guard refuses any
 * TRUNCATE of admins, so the reset runs the owner's way: in one transaction with the setting on.
 */
export async function truncateCascade(db: Db, tables: readonly string[]) {
  await db.transaction(async (tx) => {
    await tx.execute(sql`set local podu.allow_admin_change = 'on'`);
    await tx.execute(sql.raw(`truncate ${tables.join(', ')} restart identity cascade`));
  });
}

/** A fixed, well-formed admin session token for this user (43 base64url characters, like a real one). */
export const testAdminToken = (userId: number) => createHash('sha256').update(`test admin session ${userId}`).digest('base64url');

/**
 * An admin session row for the GitHub account `providerAccountId` that never expires or goes idle (tests run on fixed
 * clocks far from now), and puts its token in the cookie jar. Tests of expiry make real sessions with
 * createAdminSession instead.
 */
export async function ensureAdminSession(db: Db, userId: number, providerAccountId = String(userId), provider = 'github') {
  const token = testAdminToken(userId);
  await db.execute(
    sql`insert into admin_sessions (token_hash, provider, provider_account_id, created_at, last_seen_at, expires_at) values (${hashToken(token)}, ${provider}, ${providerAccountId}, now(), 'infinity', 'infinity') on conflict do nothing`,
  );
  setAdminCookie(token);
  return token;
}

/**
 * Makes user `userId` an admin for its GitHub account with the same id (the account test sessions sign in with, see
 * tests/helpers/session.ts), signed in to Admin: a live admin session whose token is in the cookie jar. Adds a minimal
 * users row when there is none; a second call changes nothing.
 */
export async function ensureAdmin(db: Db, userId: number, login = `admin${userId}`) {
  await db.execute(sql`insert into users (id, login, gh_created_at) values (${userId}, ${login}, '2020-01-01T00:00:00Z') on conflict (id) do nothing`);
  await db.transaction(async (tx) => {
    await tx.execute(sql`set local podu.allow_admin_change = 'on'`);
    await tx.execute(
      sql`insert into admins (provider, provider_account_id, user_id, note) values ('github', ${String(userId)}, ${userId}, 'test admin') on conflict do nothing`,
    );
  });
  await ensureAdminSession(db, userId);
}
