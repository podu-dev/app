/**
 * Server-side admin sessions (src/lib/admin/session.ts): made only for an account in admins, only as a hash, ended by
 * expiry (12 h), idleness (2 h), deletion, sign-out or the admins row going; tied to the exact sign-in account.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import { addAdminRow } from '../helpers/admins';
import type { Db } from '@/db/client';
import { adminSessions, admins, auditLog, providerAccounts, users } from '@/db/schema';
import { ADMIN_ALERT_TO, ADMIN_IDLE_MS, ADMIN_SESSION_MS, createAdminSession, endAdminSession, hashToken, validateAdminSession, validateAdminSessionHash, type AdminSignIn } from '@/lib/admin/session';
import { auditKind, auditTarget, auditText } from '@/lib/admin/audit-text';
import { prune } from '@/lib/cron/prune';
import { RecordingMailer, type Mailer } from '@/lib/mail/types';
import type { SignedInUser } from '@/lib/pods/service';

vi.mock('@/auth', () => ({ auth: async () => null }));

const OWNER_ID = 108043975;
const OTHER_ADMIN = 4242;
const GITLAB_ADMIN = 5151;
const T0 = new Date('2027-03-01T08:00:00Z');
const MIN = 60_000;
let db: Db;
let mailer: RecordingMailer;
let clock: Date;

const deps = (m: Mailer = mailer) => ({ db, mailer: m, now: () => clock });
const owner = (over: Partial<AdminSignIn> = {}): AdminSignIn => ({ userId: OWNER_ID, provider: 'github', providerAccountId: String(OWNER_ID), login: 'IamOwner', twoFactor: true, ...over });
const session = (a: AdminSignIn = owner()): SignedInUser => ({ id: a.userId, login: a.login, provider: a.provider, providerAccountId: a.providerAccountId });
const rows = () => db.select().from(adminSessions);
const at = (ms: number) => {
  clock = new Date(T0.getTime() + ms);
};

async function make(a: AdminSignIn = owner()): Promise<string> {
  const r = await createAdminSession(deps(), a);
  if (!r.ok) throw new Error(`no session: ${r.reason}`);
  return r.token;
}

beforeAll(async () => {
  db = await createTestDb();
  await db.insert(users).values([
    { id: OWNER_ID, login: 'IamOwner', email: 'owner@example.com', ghCreatedAt: new Date('2018-01-01') },
    { id: OTHER_ADMIN, login: 'second', ghCreatedAt: new Date('2018-01-01') },
    { id: GITLAB_ADMIN, login: 'lab-admin', ghCreatedAt: new Date('2018-01-01') },
  ]);
  await db.insert(providerAccounts).values([
    { userId: OWNER_ID, provider: 'github', providerAccountId: String(OWNER_ID), login: 'IamOwner', accountCreatedAt: new Date('2018-01-01') },
    // The owner's linked GitLab account.
    { userId: OWNER_ID, provider: 'gitlab', providerAccountId: '9901', login: 'owner-gl', accountCreatedAt: new Date('2018-01-01') },
    { userId: OTHER_ADMIN, provider: 'github', providerAccountId: String(OTHER_ADMIN), login: 'second', accountCreatedAt: new Date('2018-01-01') },
    { userId: GITLAB_ADMIN, provider: 'gitlab', providerAccountId: '7070', login: 'lab-admin', accountCreatedAt: new Date('2018-01-01') },
  ]);
  await addAdminRow(db, OWNER_ID, 'github', String(OWNER_ID));
  await addAdminRow(db, OTHER_ADMIN, 'github', String(OTHER_ADMIN));
  await addAdminRow(db, GITLAB_ADMIN, 'gitlab', '7070');
});
beforeEach(async () => {
  await db.delete(adminSessions);
  mailer = new RecordingMailer();
  clock = T0;
});

describe('createAdminSession', () => {
  it('an admins account gets a 32-byte random token; the database keeps only its sha-256, for 12 hours', async () => {
    const token = await make();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    const all = await rows();
    expect(all).toEqual([
      { tokenHash: hashToken(token), provider: 'github', providerAccountId: String(OWNER_ID), createdAt: T0, lastSeenAt: T0, expiresAt: new Date(T0.getTime() + 12 * 60 * MIN) },
    ]);
    expect(all[0].tokenHash).toMatch(/^[0-9a-f]{64}$/);
    // The token itself is nowhere in the database.
    const dump = JSON.stringify(await db.execute(sql`select * from admin_sessions`)) + JSON.stringify(await db.select().from(auditLog));
    expect(dump).not.toContain(token);
    expect(await make()).not.toBe(token);
  });

  it('every new session mails hello@podu.dev and writes an audit row (no address of the visitor anywhere)', async () => {
    await make();
    expect(mailer.sent).toHaveLength(1);
    const m = mailer.sent[0];
    expect(m.to).toBe(ADMIN_ALERT_TO);
    expect(ADMIN_ALERT_TO).toBe('hello@podu.dev');
    expect(m.subject).toBe('Admin sign-in to Podu at 1 March 2027, 08:00 UTC with GitHub @IamOwner');
    expect(m.text).not.toContain('did not report');
    const [row] = await db.select().from(auditLog).where(eq(auditLog.action, 'admin_sign_in'));
    expect(row).toMatchObject({ userId: OWNER_ID, actor: '@IamOwner', action: 'admin_sign_in', podName: null, before: null, after: { provider: 'github', twoFactor: 'on' }, createdAt: T0 });
    expect(JSON.stringify(row)).not.toMatch(/\d+\.\d+\.\d+\.\d+/);
    const audit = { id: row.id, at: row.createdAt.toISOString(), actor: row.actor, userId: row.userId, action: row.action, podName: row.podName, before: row.before, after: row.after };
    expect(auditText(audit)).toBe('Opened an admin session, signed in with GitHub.');
    expect(auditKind('admin_sign_in').word).toBe('Admin sign-in');
    expect(auditTarget(audit, new Map())).toEqual({ kind: 'none', text: 'Admin' });
    await db.delete(auditLog);
  });

  it('GitHub did not report two-factor status: a session, and the mail and audit row say so', async () => {
    const token = await make(owner({ twoFactor: undefined }));
    expect(await validateAdminSession(deps(), session(), token)).toBe(true);
    expect(mailer.sent[0].text).toContain('GitHub did not report two-factor status for this account.');
    expect(mailer.sent[0].html).toContain('GitHub did not report two-factor status for this account.');
    const [row] = await db.select().from(auditLog).where(eq(auditLog.action, 'admin_sign_in'));
    expect(row.after).toEqual({ provider: 'github', twoFactor: 'not_reported' });
    expect(auditText({ id: row.id, at: '', actor: row.actor, userId: row.userId, action: row.action, podName: null, before: null, after: row.after })).toBe(
      'Opened an admin session, signed in with GitHub. GitHub did not report two-factor status.',
    );
    await db.delete(auditLog);
  });

  it('two-factor off: no session, no mail, no audit row; the reason is returned', async () => {
    expect(await createAdminSession(deps(), owner({ twoFactor: false }))).toEqual({ ok: false, reason: 'two-factor-off' });
    expect(await rows()).toEqual([]);
    expect(mailer.sent).toEqual([]);
    expect(await db.select().from(auditLog)).toEqual([]);
  });

  describe('a GitLab admins account: two-factor as GitLab reports it', () => {
    const lab = (twoFactor: boolean | undefined) => owner({ userId: GITLAB_ADMIN, provider: 'gitlab', providerAccountId: '7070', login: 'lab-admin', twoFactor });

    it('off: refused like GitHub, nothing written, no mail', async () => {
      expect(await createAdminSession(deps(), lab(false))).toEqual({ ok: false, reason: 'two-factor-off' });
      expect(await rows()).toEqual([]);
      expect(mailer.sent).toEqual([]);
    });

    it('on: a session, and the alert names GitLab', async () => {
      expect((await createAdminSession(deps(), lab(true))).ok).toBe(true);
      expect(mailer.sent[0].subject).toBe('Admin sign-in to Podu at 1 March 2027, 08:00 UTC with GitLab @lab-admin');
      expect(mailer.sent[0].text).not.toContain('did not report');
      await db.delete(auditLog);
    });

    it('not reported: a session, and the alert says GitLab did not report it', async () => {
      expect((await createAdminSession(deps(), lab(undefined))).ok).toBe(true);
      expect(mailer.sent[0].text).toContain('GitLab did not report two-factor status for this account.');
      expect(mailer.sent[0].text).not.toContain('GitHub');
      await db.delete(auditLog);
    });
  });

  it.each([
    ['the owner through the linked GitLab account', owner({ provider: 'gitlab', providerAccountId: '9901', login: 'owner-gl' })],
    ['a GitLab account whose id is the owner GitHub id', owner({ provider: 'gitlab', providerAccountId: String(OWNER_ID), userId: 1_000_000_000_000_001, login: 'impostor' })],
    ['the owner GitHub account claimed for another user id', owner({ userId: OTHER_ADMIN })],
    ['an account that is not in admins', owner({ providerAccountId: '777', userId: 777 })],
  ])('%s: no session, nothing written, no mail', async (_n, a) => {
    expect(await createAdminSession(deps(), a)).toEqual({ ok: false, reason: 'not-admin' });
    expect(await rows()).toEqual([]);
    expect(mailer.sent).toEqual([]);
  });

  it('a failing mailer never stops the session (it is logged)', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = await createAdminSession(deps({ send: async () => Promise.reject(new Error('boom')) }), owner());
    expect(r.ok).toBe(true);
    expect(await rows()).toHaveLength(1);
    expect(err).toHaveBeenCalledWith('Mail failed', 'Error');
    err.mockRestore();
    await db.delete(auditLog);
  });

  it('every earlier session of the same account (live, expired or idle) is cleared when a new one is made; other accounts are left alone', async () => {
    const live = await make();
    const old = await make();
    expect((await rows()).map((r) => r.tokenHash)).toEqual([hashToken(old)]);
    expect(live).not.toBe(old);
    const other = await make(owner({ userId: OTHER_ADMIN, providerAccountId: String(OTHER_ADMIN), login: 'second' }));
    at(ADMIN_IDLE_MS + MIN);
    const fresh = await make();
    expect((await rows()).map((r) => r.tokenHash).sort()).toEqual([hashToken(other), hashToken(fresh)].sort());
    expect(old).not.toBe(fresh);
    await db.delete(auditLog);
  });
});

describe('validateAdminSession', () => {
  it('the session of this account for this user: true, and last_seen_at moves at most once a minute', async () => {
    const token = await make();
    at(30_000);
    expect(await validateAdminSession(deps(), session(), token)).toBe(true);
    expect((await rows())[0].lastSeenAt).toEqual(T0);
    at(90_000);
    expect(await validateAdminSession(deps(), session(), token)).toBe(true);
    expect((await rows())[0].lastSeenAt).toEqual(clock);
  });

  it('idle for 2 hours: false', async () => {
    const token = await make();
    at(ADMIN_IDLE_MS - MIN);
    expect(await validateAdminSession(deps(), session(), token)).toBe(true);
    at(ADMIN_IDLE_MS - MIN + ADMIN_IDLE_MS + 1);
    expect(await validateAdminSession(deps(), session(), token)).toBe(false);
  });

  it('12 hours after sign-in: false, even when used all along', async () => {
    const token = await make();
    for (let t = 0; t < ADMIN_SESSION_MS; t += 60 * MIN) {
      at(t);
      expect(await validateAdminSession(deps(), session(), token)).toBe(true);
    }
    at(ADMIN_SESSION_MS);
    expect(await validateAdminSession(deps(), session(), token)).toBe(false);
  });

  it('a deleted session, or one ended with endAdminSession: false', async () => {
    const a = await make();
    await db.delete(adminSessions).where(eq(adminSessions.tokenHash, hashToken(a)));
    expect(await validateAdminSession(deps(), session(), a)).toBe(false);
    const b = await make();
    await endAdminSession(deps(), b);
    expect(await rows()).toEqual([]);
    expect(await validateAdminSession(deps(), session(), b)).toBe(false);
  });

  it("account A's session with account B's JWT, or with another provider or user id: false", async () => {
    const token = await make();
    const b = session(owner({ userId: OTHER_ADMIN, providerAccountId: String(OTHER_ADMIN), login: 'second' }));
    expect(await validateAdminSession(deps(), b, token)).toBe(false);
    expect(await validateAdminSession(deps(), { ...session(), provider: 'gitlab', providerAccountId: '9901' }, token)).toBe(false);
    expect(await validateAdminSession(deps(), { ...session(), id: OTHER_ADMIN }, token)).toBe(false);
    expect(await validateAdminSession(deps(), session(), token)).toBe(true);
  });

  it('no cookie, a malformed cookie or no user: false without asking the database', async () => {
    const token = await make();
    const spy = vi.spyOn(db, 'select');
    for (const c of [null, undefined, '', 'x', token + 'A', token.slice(1), `${token.slice(0, 42)}=`, hashToken(token)]) expect(await validateAdminSession(deps(), session(), c)).toBe(false);
    expect(await validateAdminSession(deps(), null, token)).toBe(false);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('deleting the admins row the owner way ends its sessions at once (cascade) and the next check is false', async () => {
    const token = await make(owner({ userId: OTHER_ADMIN, providerAccountId: String(OTHER_ADMIN), login: 'second' }));
    const who = session(owner({ userId: OTHER_ADMIN, providerAccountId: String(OTHER_ADMIN), login: 'second' }));
    expect(await validateAdminSession(deps(), who, token)).toBe(true);
    await db.transaction(async (tx) => {
      await tx.execute(sql`set local podu.allow_admin_change = 'on'`);
      await tx.execute(sql`delete from admins where provider = 'github' and provider_account_id = ${String(OTHER_ADMIN)}`);
    });
    expect(await rows()).toEqual([]);
    expect(await validateAdminSession(deps(), who, token)).toBe(false);
    await addAdminRow(db, OTHER_ADMIN, 'github', String(OTHER_ADMIN));
    // Coming back as an admin needs a new sign-in: the old token stays dead.
    expect(await validateAdminSession(deps(), who, token)).toBe(false);
    await db.delete(auditLog);
  });
});

describe('validateAdminSessionHash (a session named by its hash, for a request without the Strict cookie)', () => {
  it('the same rules as the cookie: this account and user, idle 2 hours and 12 hours end it; last_seen_at moves', async () => {
    const token = await make();
    const hash = hashToken(token);
    at(90_000);
    expect(await validateAdminSessionHash(deps(), session(), hash)).toBe(true);
    expect((await rows())[0].lastSeenAt).toEqual(clock);
    expect(await validateAdminSessionHash(deps(), { ...session(), provider: 'gitlab', providerAccountId: '9901' }, hash)).toBe(false);
    expect(await validateAdminSessionHash(deps(), { ...session(), id: OTHER_ADMIN }, hash)).toBe(false);
    at(90_000 + ADMIN_IDLE_MS + 1);
    expect(await validateAdminSessionHash(deps(), session(), hash)).toBe(false);
    // Used all along, it still ends 12 hours after sign-in.
    at(0);
    const kept = hashToken(await make());
    for (let t = 0; t < ADMIN_SESSION_MS; t += 60 * MIN) {
      at(t);
      expect(await validateAdminSessionHash(deps(), session(), kept)).toBe(true);
    }
    at(ADMIN_SESSION_MS);
    expect(await validateAdminSessionHash(deps(), session(), kept)).toBe(false);
  });

  it('the raw token, a malformed hash or no user: false without asking the database', async () => {
    const token = await make();
    const spy = vi.spyOn(db, 'select');
    for (const v of [null, undefined, '', token, hashToken(token).toUpperCase(), hashToken(token) + '0', hashToken(token).slice(1)]) expect(await validateAdminSessionHash(deps(), session(), v)).toBe(false);
    expect(await validateAdminSessionHash(deps(), null, hashToken(token))).toBe(false);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});

describe('prune', () => {
  it('clears expired and idle admin sessions, keeps live ones, never touches admins', async () => {
    const adminsBefore = await db.select().from(admins);
    const dead = await make();
    at(ADMIN_IDLE_MS + MIN);
    const live = await make(owner({ userId: OTHER_ADMIN, providerAccountId: String(OTHER_ADMIN), login: 'second' }));
    await db.update(adminSessions).set({ lastSeenAt: T0 }).where(eq(adminSessions.tokenHash, hashToken(dead)));
    const counts = await prune({ db, now: () => clock });
    expect(counts.adminSessions).toBe(1);
    expect((await rows()).map((r) => r.tokenHash)).toEqual([hashToken(live)]);
    expect(await db.select().from(admins)).toEqual(adminsBefore);
    await db.delete(auditLog);
  });
});
