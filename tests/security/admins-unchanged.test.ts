/**
 * Nothing the app does can add or change an admins row: sign-in with any crafted profile (admin-looking fields, the
 * owner's ids and email on every provider), linking by email, prune, and backup plus restore. The admins table after
 * all of it is exactly what the owner put there. Admin sessions are made only for the owner's own GitHub account.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Account } from 'next-auth';
import { asc } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import { addAdminRow } from '../helpers/admins';
import { clearJar } from '../helpers/admin-cookie';
import { FakeBackupStore } from '../helpers/backup-store';
import type { Db } from '@/db/client';
import { adminSessions, admins, providerAccounts, users } from '@/db/schema';
import type { FetchFn } from '@/lib/auth/providers';
import { loadSnapshot, restoreSnapshot } from '@/lib/backup/restore';
import { runBackup } from '@/lib/cron/backup';
import { prune } from '@/lib/cron/prune';
import { RecordingMailer } from '@/lib/mail/types';

vi.mock('@/auth', () => ({ auth: async () => null }));

import { jwtCallback, signInCallback, signInEvent } from '@/lib/auth/config';

const OWNER_ID = 108043975;
const NOW = new Date('2027-03-01T12:00:00Z');
const GITLAB_ON = { AUTH_GITLAB_ID: 'id', AUTH_GITLAB_SECRET: 'secret' };
let db: Db;
const deps = () => ({ db, mailer: new RecordingMailer(), now: () => NOW });
const adminRows = () => db.select().from(admins).orderBy(asc(admins.provider), asc(admins.providerAccountId));

/** GitHub's /user/emails answer for the sign-in: this verified primary address. */
const emailsOf =
  (email: string | null): FetchFn =>
  async () =>
    Response.json(email ? [{ email, primary: true, verified: true }] : []);

/** Fields a provider profile (or someone who controls one) might use to look like an admin. */
const ADMINISH = { site_admin: true, is_admin: true, isAdmin: true, admin: true, role: 'admin', podLimit: 999, pod_limit: 999, user_id: OWNER_ID, userId: OWNER_ID, uid: OWNER_ID };

const PROFILES: [string, string, Record<string, unknown>, string | null][] = [
  ['github', 'a new GitHub user with admin-looking fields', { id: 7001, login: 'gh-admin', created_at: '2019-01-01T00:00:00Z', two_factor_authentication: true, ...ADMINISH }, 'new@example.com'],
  ['github', 'a GitHub user whose verified email is the owner email (links to the owner)', { id: 7002, login: 'gh-twin', created_at: '2019-01-01T00:00:00Z', two_factor_authentication: true, ...ADMINISH }, 'owner@example.com'],
  ['github', 'the owner GitHub account itself, two-factor off', { id: OWNER_ID, login: 'IamOwner', created_at: '2018-01-01T00:00:00Z', two_factor_authentication: false, ...ADMINISH }, 'owner@example.com'],
  ['github', 'the owner GitHub account itself, two-factor on', { id: OWNER_ID, login: 'IamOwner', created_at: '2018-01-01T00:00:00Z', two_factor_authentication: true, ...ADMINISH }, 'owner@example.com'],
  ['gitlab', 'a GitLab account whose id is the owner GitHub id', { id: OWNER_ID, username: 'impostor', created_at: '2019-01-01T00:00:00Z', email: 'imp@example.com', confirmed_at: '2019-01-02T00:00:00Z', ...ADMINISH }, null],
  ['gitlab', 'a GitLab account with the owner verified email (links to the owner)', { id: 9901, username: 'owner-gl', created_at: '2019-01-01T00:00:00Z', email: 'OWNER@example.com', confirmed_at: '2019-01-02T00:00:00Z', ...ADMINISH }, null],
  ['gitlab', 'a GitLab account with the owner email, unconfirmed', { id: 9902, username: 'owner-unconfirmed', created_at: '2019-01-01T00:00:00Z', email: 'owner@example.com', confirmed_at: null, ...ADMINISH }, null],
  ['gitlab', 'a GitLab admin of gitlab.com', { id: 1, username: 'root', created_at: '2011-01-01T00:00:00Z', email: 'root@example.com', confirmed_at: '2011-01-02T00:00:00Z', is_admin: true }, null],
  ['github', 'a GitHub profile with id 1 (a small Podu user id)', { id: 1, login: 'one', created_at: '2008-01-01T00:00:00Z', two_factor_authentication: true, ...ADMINISH }, null],
];

beforeAll(async () => {
  db = await createTestDb();
  await db.insert(users).values({ id: OWNER_ID, login: 'IamOwner', email: 'owner@example.com', emailVerified: true, ghCreatedAt: new Date('2018-01-01'), lastLoginAt: new Date('2020-01-01') });
  await db.insert(providerAccounts).values({ userId: OWNER_ID, provider: 'github', providerAccountId: String(OWNER_ID), login: 'IamOwner', accountCreatedAt: new Date('2018-01-01') });
  await addAdminRow(db, OWNER_ID, 'github', String(OWNER_ID), 'Owner');
});

describe('no sign-in, linking, prune or restore can add or change an admins row', () => {
  it('runs them all and admins is exactly as the owner left it', async () => {
    const before = await adminRows();
    expect(before).toHaveLength(1);

    for (const [provider, what, profile, email] of PROFILES) {
      clearJar();
      const acc: Account = { provider, providerAccountId: String(profile.id), type: 'oauth', access_token: 'tok' };
      const ok = await signInCallback({ deps, fetchFn: emailsOf(email), env: GITLAB_ON }, acc, profile);
      if (ok === true) expect(await jwtCallback(() => db, {}, acc), what).not.toBeNull();
      await signInEvent(deps, acc);
      expect(await adminRows(), what).toEqual(before);
    }
    // Linking happened (the owner now has the GitLab and second GitHub accounts) without touching admins.
    const owned = await db.select().from(providerAccounts).orderBy(asc(providerAccounts.id));
    expect(owned.filter((a) => a.userId === OWNER_ID).map((a) => `${a.provider}:${a.providerAccountId}`)).toEqual(['github:108043975', 'github:7002', 'gitlab:9901']);
    // Only the owner's GitHub account, with two-factor on, got an admin session.
    expect((await db.select().from(adminSessions)).map((s) => `${s.provider}:${s.providerAccountId}`)).toEqual(['github:108043975']);

    // Prune, far enough ahead that the session and idle users are all past their time.
    await prune({ db, now: () => new Date(NOW.getTime() + 400 * 86_400_000) });
    expect(await adminRows()).toEqual(before);
    expect(await db.select().from(adminSessions)).toEqual([]);

    // Backup and restore into a fresh database: admins is never carried over.
    const store = new FakeBackupStore();
    expect(await runBackup({ db, now: () => NOW }, store)).toMatchObject({ status: 'complete' });
    const target = await createTestDb();
    await restoreSnapshot(target, await loadSnapshot(store, NOW.toISOString().slice(0, 10)));
    expect(await target.select().from(admins)).toEqual([]);
    expect(await target.select().from(adminSessions)).toEqual([]);
    expect(await adminRows()).toEqual(before);
  });
});
