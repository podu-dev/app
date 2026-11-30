import { createHash } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { hashToken } from '@/lib/admin/session';
import { setAdminCookie } from './admin-cookie';

export async function addAdminRow(db: Db, userId: number, provider: 'github' | 'gitlab' | 'google' = 'github', providerAccountId = String(userId), note = 'test admin') {
  await db.transaction(async (tx) => {
    await tx.execute(sql`set local podu.allow_admin_change = 'on'`);
    await tx.execute(sql`insert into admins (provider, provider_account_id, user_id, note) values (${provider}, ${providerAccountId}, ${userId}, ${note})`);
  });
}

export async function truncateCascade(db: Db, tables: readonly string[]) {
  await db.transaction(async (tx) => {
    await tx.execute(sql`set local podu.allow_admin_change = 'on'`);
    await tx.execute(sql.raw(`truncate ${tables.join(', ')} restart identity cascade`));
  });
}

export const testAdminToken = (userId: number) => createHash('sha256').update(`test admin session ${userId}`).digest('base64url');

export async function ensureAdminSession(db: Db, userId: number, providerAccountId = String(userId), provider = 'github') {
  const token = testAdminToken(userId);
  await db.execute(
    sql`insert into admin_sessions (token_hash, provider, provider_account_id, created_at, last_seen_at, expires_at) values (${hashToken(token)}, ${provider}, ${providerAccountId}, now(), 'infinity', 'infinity') on conflict do nothing`,
  );
  setAdminCookie(token);
  return token;
}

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
