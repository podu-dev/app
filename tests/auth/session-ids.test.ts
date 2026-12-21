import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Account } from 'next-auth';
import type { JWT } from 'next-auth/jwt';
import { createTestDb } from '../helpers/db';
import type { Db } from '@/db/client';
import { providerAccounts, USER_LOCAL_ID_START, users } from '@/db/schema';
import type { FetchFn } from '@/lib/auth/providers';
import { RecordingMailer } from '@/lib/mail/types';

const h = vi.hoisted(() => ({ session: null as unknown }));
vi.mock('@/auth', () => ({ auth: async () => h.session }));

import { jwtCallback, signInCallback } from '@/lib/auth/config';
import { sessionUser } from '@/lib/api/http';

const OWNER_ID = 108043975;
const GITLAB_ON = { AUTH_GITLAB_ID: 'id', AUTH_GITLAB_SECRET: 'secret' };
let db: Db;
const deps = () => ({ db, mailer: new RecordingMailer(), now: () => new Date('2027-03-01T00:00:00Z') });
const noEmails: FetchFn = async () => Response.json([]);
const account = (provider: string, providerAccountId: string): Account => ({ provider, providerAccountId, type: 'oauth', access_token: 'tok' });
const getDb = () => db;

/** One whole sign-in the way Auth.js runs it: signIn, then jwt with the very same account object. */
async function signInFlow(provider: string, profile: Record<string, unknown>, env: Record<string, string> = GITLAB_ON) {
  const acc = account(provider, String(profile.id));
  const ok = await signInCallback({ deps, fetchFn: noEmails, env }, acc, profile);
  const token = ok ? await jwtCallback(getDb, { sub: String(profile.id), name: 'x' }, acc) : null;
  return { ok, token };
}

beforeAll(async () => {
  db = await createTestDb();
  await db.insert(users).values({ id: OWNER_ID, login: 'owner', email: 'owner@example.com', ghCreatedAt: new Date('2018-01-01') });
  await db.insert(providerAccounts).values({ userId: OWNER_ID, provider: 'github', providerAccountId: String(OWNER_ID), login: 'owner', accountCreatedAt: new Date('2018-01-01') });
});
afterEach(() => {
  h.session = null;
});

describe('the session user id always comes from the database', () => {
  it('a GitLab profile whose id is the owner GitHub id never becomes uid = that id', async () => {
    const { ok, token } = await signInFlow('gitlab', { id: OWNER_ID, username: 'fake-owner', created_at: '2020-01-01T00:00:00Z', email: 'fake-owner@example.com', confirmed_at: '2020-01-02T00:00:00Z' });
    expect(ok).toBe(true);
    expect(token?.uid).not.toBe(OWNER_ID);
    expect(Number(token?.uid)).toBeGreaterThanOrEqual(USER_LOCAL_ID_START);
    expect(token).toEqual({ uid: token?.uid, provider: 'gitlab', pid: String(OWNER_ID), login: 'fake-owner' });
    // Nothing from the provider's default token (its `sub` is the profile id) is kept.
    expect(token).not.toHaveProperty('sub');
  });

  it('a GitHub sign-in: uid is the user id resolution returned, the login is the Podu login', async () => {
    const { token } = await signInFlow('github', { id: OWNER_ID, login: 'owner-renamed', created_at: '2018-01-01T00:00:00Z' });
    expect(token).toEqual({ uid: OWNER_ID, provider: 'github', pid: String(OWNER_ID), login: 'owner-renamed' });
  });

  it('jwt at sign-in with an account signIn never resolved gives no session', async () => {
    const acc = account('github', String(OWNER_ID));
    expect(await jwtCallback(getDb, { sub: String(OWNER_ID), uid: OWNER_ID } as JWT, acc)).toBeNull();
    // A resolved account is used once only.
    const other = account('github', String(OWNER_ID));
    expect(await signInCallback({ deps, fetchFn: noEmails, env: {} }, other, { id: OWNER_ID, login: 'owner', created_at: '2018-01-01T00:00:00Z' })).toBe(true);
    expect(await jwtCallback(getDb, {}, other)).not.toBeNull();
    expect(await jwtCallback(getDb, {}, other)).toBeNull();
  });

  it('the profile must be the account Auth.js signed in', async () => {
    const acc = account('github', '424242');
    expect(await signInCallback({ deps, fetchFn: noEmails, env: {} }, acc, { id: OWNER_ID, login: 'owner', created_at: '2018-01-01T00:00:00Z' })).toBe(false);
    expect(await jwtCallback(getDb, {}, acc)).toBeNull();
  });

  it('GitLab is refused while it is not turned on, and an unknown provider always', async () => {
    expect((await signInFlow('gitlab', { id: 5151, username: 'x', created_at: '2020-01-01T00:00:00Z' }, {})).ok).toBe(false);
    expect((await signInFlow('google', { id: 5152, username: 'x', created_at: '2020-01-01T00:00:00Z' })).ok).toBe(false);
    expect(await signInCallback({ deps, fetchFn: noEmails, env: GITLAB_ON }, null, { id: 1 })).toBe(false);
    expect(await signInCallback({ deps, fetchFn: noEmails, env: GITLAB_ON }, account('github', '1'), undefined)).toBe(false);
  });
});

describe('sessions made before the sign-in account was stored', () => {
  it('a token with a valid provider and pid is kept as it is', async () => {
    const t = { uid: 5, provider: 'gitlab', pid: '77', login: 'x' };
    expect(await jwtCallback(getDb, t, undefined)).toBe(t);
  });

  it('an old token for a user with the same GitHub account becomes that GitHub sign-in', async () => {
    expect(await jwtCallback(getDb, { uid: OWNER_ID, login: 'owner' }, undefined)).toEqual({ uid: OWNER_ID, login: 'owner', provider: 'github', pid: String(OWNER_ID) });
  });

  it('any other old or malformed token is ended', async () => {
    const gl = (await db.select().from(providerAccounts)).find((a) => a.provider === 'gitlab')!;
    await db.insert(users).values({ id: 6060, login: 'no-gh-row', ghCreatedAt: new Date('2019-01-01') });
    for (const t of [
      { uid: gl.userId, login: 'x' },
      { uid: 6060, login: 'x' },
      { uid: 99999, login: 'ghost' },
      { login: 'x' },
      { uid: 'abc' },
      { uid: OWNER_ID, provider: 'github' }, // half the new fields: treated as old, still the owner GitHub row
      { uid: 6060, provider: 'github', pid: '0' },
      { uid: 6060, provider: 'evil', pid: '6060' },
    ] as JWT[]) {
      const out = await jwtCallback(getDb, t, undefined);
      if (t.uid === OWNER_ID) expect(out).toMatchObject({ provider: 'github', pid: String(OWNER_ID) });
      else expect(out, JSON.stringify(t)).toBeNull();
    }
  });
});

describe('sessionUser', () => {
  it('returns the id, login and the sign-in account', async () => {
    h.session = { user: { id: 5, login: 'x', provider: 'gitlab', providerAccountId: '77' } };
    expect(await sessionUser()).toEqual({ id: 5, login: 'x', provider: 'gitlab', providerAccountId: '77' });
  });

  it('is null without a valid sign-in account, id or login', async () => {
    for (const user of [
      { id: 5, login: 'x' },
      { id: 5, login: 'x', provider: 'github' },
      { id: 5, login: 'x', provider: '', providerAccountId: '' },
      { id: 5, login: 'x', provider: 'google', providerAccountId: '5' },
      { id: 5, login: 'x', provider: 'github', providerAccountId: '05' },
      { id: 5, login: 'x', provider: 'github', providerAccountId: '5 ' },
      { id: 0, login: 'x', provider: 'github', providerAccountId: '5' },
      { id: '5', login: 'x', provider: 'github', providerAccountId: '5' },
      { id: 5, login: '', provider: 'github', providerAccountId: '5' },
    ]) {
      h.session = { user };
      expect(await sessionUser(), JSON.stringify(user)).toBeNull();
    }
  });
});
