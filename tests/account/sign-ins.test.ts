import { beforeAll, describe, expect, it } from 'vitest';
import { createTestDb } from '../helpers/db';
import type { Db } from '@/db/client';
import { providerAccounts, users } from '@/db/schema';
import { accountLogin, linkedLogins, signInLogin } from '@/lib/account/sign-ins';
import { loginText } from '@/lib/account/provider-login';
import { listUsersPage, userQuery } from '@/lib/admin/users';
import * as t from '@/lib/mail/templates';

let db: Db;
const D = new Date('2020-01-01T00:00:00Z');

beforeAll(async () => {
  db = await createTestDb();
  await db.insert(users).values([
    { id: 51, login: 'ann', ghCreatedAt: D },
    { id: 52, login: 'gl-only', ghCreatedAt: D },
    { id: 53, login: 'legacy', ghCreatedAt: D },
  ]);
  await db.insert(providerAccounts).values([
    { userId: 51, provider: 'github', providerAccountId: '51', login: 'ann', accountCreatedAt: D },
    { userId: 52, provider: 'gitlab', providerAccountId: '7052', login: 'gl-only', accountCreatedAt: D },
    { userId: 51, provider: 'gitlab', providerAccountId: '7051', login: 'ann-gl', accountCreatedAt: D },
  ]);
});

describe('loginText', () => {
  it('"GitHub @alice" with a provider, "@alice" without; Google is named already', () => {
    expect(loginText({ provider: 'github', login: 'alice' })).toBe('GitHub @alice');
    expect(loginText({ provider: 'gitlab', login: 'alice' })).toBe('GitLab @alice');
    expect(loginText({ provider: 'google', login: 'alice' })).toBe('Google @alice');
    expect(loginText({ provider: null, login: 'alice' })).toBe('@alice');
  });
});

describe('linkedLogins', () => {
  it("each user's sign-ins, oldest first; users with none get []; no ids, no query", async () => {
    const m = await linkedLogins(db, [51, 52, 53, 51]);
    expect(m.get(51)).toEqual([
      { provider: 'github', login: 'ann' },
      { provider: 'gitlab', login: 'ann-gl' },
    ]);
    expect(m.get(52)).toEqual([{ provider: 'gitlab', login: 'gl-only' }]);
    expect(m.get(53)).toEqual([]);
    expect((await linkedLogins({} as Db, [])).size).toBe(0);
  });
});

describe('accountLogin and signInLogin', () => {
  it('accountLogin: the first sign-in account (the one users.login mirrors); none → the bare login', async () => {
    expect(await accountLogin(db, 51, 'ann')).toEqual({ provider: 'github', login: 'ann' });
    expect(await accountLogin(db, 52, 'gl-only')).toEqual({ provider: 'gitlab', login: 'gl-only' });
    expect(await accountLogin(db, 53, 'legacy')).toEqual({ provider: null, login: 'legacy' });
  });

  it("signInLogin: the session's own account and its login there; another user's account is never shown", async () => {
    expect(await signInLogin(db, { id: 51, login: 'ann', provider: 'gitlab', providerAccountId: '7051' })).toEqual({ provider: 'gitlab', login: 'ann-gl' });
    expect(await signInLogin(db, { id: 51, login: 'ann', provider: 'github', providerAccountId: '51' })).toEqual({ provider: 'github', login: 'ann' });
    // GitLab account 7052 belongs to user 52: a session of user 51 claiming it falls back to its own login.
    expect(await signInLogin(db, { id: 51, login: 'ann', provider: 'gitlab', providerAccountId: '7052' })).toEqual({ provider: 'gitlab', login: 'ann' });
    expect(await signInLogin(db, { id: 53, login: 'legacy', provider: 'github', providerAccountId: '53' })).toEqual({ provider: 'github', login: 'legacy' });
  });
});

describe('Admin › Users list', () => {
  it('carries every linked sign-in per row, oldest first', async () => {
    const r = await listUsersPage({ db }, userQuery({ sort: 'login', dir: 'asc' }));
    expect(r.rows.map((u) => [u.login, u.providers])).toEqual([
      [
        'ann',
        [
          { provider: 'github', login: 'ann' },
          { provider: 'gitlab', login: 'ann-gl' },
        ],
      ],
      ['gl-only', [{ provider: 'gitlab', login: 'gl-only' }]],
      ['legacy', []],
    ]);
  });
});

describe('mails show the provider with the login, as text', () => {
  const N = 'alice';
  const GL = { provider: 'gitlab', login: 'ann-gl' } as const;

  it('admin request mails: "From: GitLab @ann-gl"; a bare login still reads "@ann"', () => {
    expect(t.adminNsRequest(N, GL, ['ns1.example.net'], 'why').text).toContain('From: GitLab @ann-gl');
    expect(t.adminMxRequest(N, GL, 'Mail Co', [{ priority: 10, host: 'mx.example.net' }], 'why').text).toContain('From: GitLab @ann-gl');
    expect(t.adminNameRequest(N, GL, 'why').text).toContain('From: GitLab @ann-gl');
    expect(t.adminNameRequest(N, 'ann', 'why').text).toContain('From: @ann');
    for (const m of [t.adminNsRequest(N, GL, [], 'x'), t.accountBanned(GL, 'x', [])]) expect(m.html).not.toContain('<svg');
  });

  it('accountBanned: the head names the provider; the appeal asks for the username, not a GitHub login', () => {
    const m = t.accountBanned(GL, 'Spam', []);
    expect(m.text).toContain('GitLab @ann-gl');
    expect(m.text).toContain('within 30 days with your username and why.');
    expect(m.text).not.toMatch(/GitHub/);
  });

  it('providerLinked: "Account: GitLab @ann-gl"', () => {
    const m = t.providerLinked('GitLab', 'ann-gl', new Date('2027-03-01T12:34:00Z'));
    expect(m.text).toContain('Account: GitLab @ann-gl');
  });

  it('the login is cleaned like any other supplied text', () => {
    expect(t.adminNameRequest(N, { provider: 'github', login: 'ev\u0007il\nname' }, 'why').text).toContain('From: GitHub @evil name');
  });
});
