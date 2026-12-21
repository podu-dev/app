import { beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import { addAdminRow } from '../helpers/admins';
import type { Db } from '@/db/client';
import { providerAccounts, users } from '@/db/schema';
import { accountProfile } from '@/lib/account/profile';
import { listUsersPage, userQuery } from '@/lib/admin/users';

let db: Db;
const D = new Date('2020-01-01T00:00:00Z');

beforeAll(async () => {
  db = await createTestDb();
  await db.insert(users).values([
    { id: 41, login: 'ann', ghCreatedAt: D },
    { id: 42, login: 'bob', ghCreatedAt: D },
    { id: 43, login: 'cy', ghCreatedAt: D },
  ]);
  await db.insert(providerAccounts).values([
    { userId: 41, provider: 'github', providerAccountId: '41', login: 'ann', accountCreatedAt: D },
    { userId: 41, provider: 'gitlab', providerAccountId: '9041', login: 'ann-gl', accountCreatedAt: D },
    { userId: 42, provider: 'github', providerAccountId: '42', login: 'bob', accountCreatedAt: D },
  ]);
  await addAdminRow(db, 42, 'github', '42');
  // An admins row for a GitLab account still marks its user in the list (a badge only; access is per account).
  await addAdminRow(db, 43, 'gitlab', '9043');
});

describe('Admin › Users admin badge', () => {
  it('comes from the admins table, never users.is_admin', async () => {
    await db.update(users).set({ isAdmin: true }).where(eq(users.id, 41));
    const r = await listUsersPage({ db }, userQuery({ sort: 'login', dir: 'asc' }));
    expect(r.rows.map((u) => [u.login, u.admin, u.adminVia])).toEqual([
      ['ann', false, null],
      ['bob', true, 'github'],
      ['cy', true, 'gitlab'],
    ]);
  });
});

describe('Admin › Users account age provider', () => {
  it("names the oldest account's provider by creation date, not the first linked; none without accounts", async () => {
    await db.insert(users).values({ id: 44, login: 'dee', ghCreatedAt: new Date('2015-01-01T00:00:00Z') });
    await db.insert(providerAccounts).values([
      { userId: 44, provider: 'github', providerAccountId: '44', login: 'dee', accountCreatedAt: new Date('2024-01-01T00:00:00Z') },
      { userId: 44, provider: 'gitlab', providerAccountId: '9044', login: 'dee-gl', accountCreatedAt: new Date('2015-01-01T00:00:00Z') },
    ]);
    const r = await listUsersPage({ db }, userQuery({ sort: 'login', dir: 'asc' }));
    const by = Object.fromEntries(r.rows.map((u) => [u.login, u.ageProvider]));
    expect(by).toMatchObject({ ann: 'github', bob: 'github', cy: null, dee: 'gitlab' });
  });
});

describe('accountProfile linked providers', () => {
  it('lists every linked sign-in account, oldest first', async () => {
    expect((await accountProfile({ db }, 41))?.providers).toEqual([
      { provider: 'github', login: 'ann' },
      { provider: 'gitlab', login: 'ann-gl' },
    ]);
    expect((await accountProfile({ db }, 43))?.providers).toEqual([]);
  });
});
