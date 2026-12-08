import { beforeAll, describe, expect, it } from 'vitest';
import { users } from '@/db/schema';
import type { Db } from '@/db/client';
import { accountProfile } from '@/lib/account/profile';
import { createTestDb } from '../helpers/db';

let db: Db;
beforeAll(async () => {
  db = await createTestDb();
});

describe('accountProfile', () => {
  it('the user’s own facts, the effective limit, and never the admin’s reasons', async () => {
    await db.insert(users).values({
      id: 5,
      login: 'alice',
      email: 'alice@example.com',
      ghCreatedAt: new Date('2024-03-14T00:00:00Z'),
      createdAt: new Date('2026-11-01T09:00:00Z'),
      lastLoginAt: new Date('2026-11-22T10:00:00Z'),
      podLimit: 12,
      podLimitReason: 'secret admin reason',
      bannedAt: new Date('2026-11-20T00:00:00Z'),
      banReason: 'secret ban reason',
      notifyHealth: false,
    });
    const p = await accountProfile({ db }, 5);
    expect(p).toEqual({
      id: 5,
      login: 'alice',
      email: 'alice@example.com',
      githubSince: '2024-03-14T00:00:00.000Z',
      memberSince: '2026-11-01T09:00:00.000Z',
      lastSignIn: '2026-11-22T10:00:00.000Z',
      banned: true,
      notifyHealth: false,
      limit: 12,
      personalLimit: true,
      providers: [],
    });
    expect(JSON.stringify(p)).not.toContain('secret');
  });

  it('defaults: the default limit, not personal, health alerts on, no last sign-in; null for a missing user', async () => {
    await db.insert(users).values({ id: 6, login: 'bob', ghCreatedAt: new Date('2020-01-01T00:00:00Z') });
    expect(await accountProfile({ db }, 6)).toMatchObject({ limit: 15, personalLimit: false, notifyHealth: true, lastSignIn: null, email: null, banned: false });
    expect(await accountProfile({ db }, 999)).toBeNull();
  });
});
