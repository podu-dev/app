import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { admins, auditLog, mxRequests, nameRequests, nsRequests, pods, providerAccounts, users } from '@/db/schema';
import { accountStatus, deleteUserAccount, SELF_DELETE_MESSAGES } from '@/lib/account/delete';
import { deleteUserData } from '@/lib/admin/users';
import { claimPod } from '@/lib/pods/service';
import { addAdminRow } from '../helpers/admins';
import { createTestDb } from '../helpers/db';
import { ADMIN, CNAME, makeDeps, mkPod, mkUser, nm } from '../admin/helpers';

let db: Db;
let deps: ReturnType<typeof makeDeps>;
beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(() => {
  deps = makeDeps(db);
});

const userRow = async (id: number) => (await db.select().from(users).where(eq(users.id, id)))[0];
const deleteAudits = async (id: number) =>
  (await db.select().from(auditLog).where(eq(auditLog.action, 'user_delete'))).filter((r) => (r.after as { user?: number } | null)?.user === id);
const openRequest = (userId: number, status: 'open' | 'approved' | 'rejected' = 'open') => ({
  name: nm('rq'),
  userId,
  reason: 'reason text here',
  host: 'vercel',
  records: CNAME,
  status,
  decidedAt: status === 'open' ? null : new Date(),
});

describe('deleteUserAccount by the user (self-service)', () => {
  it('deletes the user row and every name request in one go; the audit row keeps only the id', async () => {
    const u = await mkUser(db, { login: 'Alice-Self' });
    await db.insert(nameRequests).values([openRequest(u.id), openRequest(u.id, 'rejected')]);
    expect(await deleteUserAccount(deps, u.id, { by: 'self', confirm: '  alice-self ' })).toEqual({ ok: true });
    expect(await userRow(u.id)).toBeUndefined();
    expect(await db.select().from(nameRequests).where(eq(nameRequests.userId, u.id))).toEqual([]);
    const rows = await deleteAudits(u.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: u.id, actor: 'self', action: 'user_delete', podName: null, before: null, after: { user: u.id } });
    // Nothing that names the person: no login, no email.
    expect(JSON.stringify(rows[0])).not.toMatch(/alice|example\.com/i);
  });

  it('refuses while any pod remains, whatever its status, and keeps everything', async () => {
    for (const status of ['active', 'pending', 'broken', 'suspended', 'deleting'] as const) {
      const u = await mkUser(db);
      await mkPod(db, u.id, { status });
      await db.insert(nameRequests).values(openRequest(u.id));
      expect(await deleteUserAccount(deps, u.id, { by: 'self', confirm: u.login }), status).toEqual({ ok: false, status: 409, error: SELF_DELETE_MESSAGES.hasPods });
      expect(await userRow(u.id), status).toBeDefined();
      expect(await db.select().from(nameRequests).where(eq(nameRequests.userId, u.id)), status).toHaveLength(1);
      expect(await deleteAudits(u.id), status).toEqual([]);
    }
  });

  it('refuses a banned user, even with no pods (they write to privacy@)', async () => {
    const u = await mkUser(db, { bannedAt: new Date(), banReason: 'spam' });
    expect(await deleteUserAccount(deps, u.id, { by: 'self', confirm: u.login })).toEqual({ ok: false, status: 403, error: SELF_DELETE_MESSAGES.banned });
    expect(await userRow(u.id)).toBeDefined();
  });

  it('refuses a user in the admins table, even with no pods (they write to privacy@), and keeps everything', async () => {
    const u = await mkUser(db);
    await addAdminRow(db, u.id);
    expect(await deleteUserAccount(deps, u.id, { by: 'self', confirm: u.login })).toEqual({ ok: false, status: 403, error: SELF_DELETE_MESSAGES.admin });
    expect(SELF_DELETE_MESSAGES.admin).toMatch(/privacy@podu\.dev/);
    expect(await userRow(u.id)).toBeDefined();
    expect(await db.select().from(admins).where(eq(admins.userId, u.id))).toHaveLength(1);
    expect(await deleteAudits(u.id)).toEqual([]);
  });

  it('the linked sign-in accounts go with the user', async () => {
    const u = await mkUser(db);
    await db.insert(providerAccounts).values([
      { userId: u.id, provider: 'github', providerAccountId: String(u.id), login: u.login, accountCreatedAt: new Date('2020-01-01T00:00:00Z') },
      { userId: u.id, provider: 'gitlab', providerAccountId: '31337', login: 'gl-user', accountCreatedAt: new Date('2020-01-01T00:00:00Z') },
    ]);
    expect(await deleteUserAccount(deps, u.id, { by: 'self', confirm: u.login })).toEqual({ ok: true });
    expect(await db.select().from(providerAccounts).where(eq(providerAccounts.userId, u.id))).toEqual([]);
  });

  it('refuses a wrong or empty confirmation (compared with the stored login, case-insensitive)', async () => {
    const u = await mkUser(db, { login: 'BobStored' });
    for (const confirm of ['', 'bob', 'bobstored2', 'someone-else']) {
      expect(await deleteUserAccount(deps, u.id, { by: 'self', confirm }), confirm).toEqual({ ok: false, status: 400, error: SELF_DELETE_MESSAGES.confirm });
    }
    expect(await userRow(u.id)).toBeDefined();
    expect(await deleteUserAccount(deps, u.id, { by: 'self', confirm: 'BOBSTORED' })).toEqual({ ok: true });
  });

  it('404 when the account is already gone', async () => {
    expect(await deleteUserAccount(deps, 987_654_321, { by: 'self', confirm: 'x' })).toEqual({ ok: false, status: 404, error: SELF_DELETE_MESSAGES.notFound });
  });

  it('a claim racing the delete never leaves a pod without its user', async () => {
    for (let i = 0; i < 3; i++) {
      const u = await mkUser(db);
      const user = { id: u.id, login: u.login };
      const [del, claim] = await Promise.all([
        deleteUserAccount(deps, u.id, { by: 'self', confirm: u.login }),
        claimPod(deps, user, { name: nm('race') }),
      ]);
      const left = await db.select().from(pods).where(eq(pods.userId, u.id));
      const row = await userRow(u.id);
      if (del.ok) {
        expect(claim.ok).toBe(false);
        expect(row).toBeUndefined();
        expect(left).toEqual([]);
      } else {
        expect(del).toEqual({ ok: false, status: 409, error: SELF_DELETE_MESSAGES.hasPods });
        expect(claim.ok).toBe(true);
        expect(row).toBeDefined();
        expect(left).toHaveLength(1);
      }
    }
  });

  it('the foreign key backs the lock: no pod row for a missing user, no user delete under a pod', async () => {
    const u = await mkUser(db);
    await mkPod(db, u.id);
    await expect(db.delete(users).where(eq(users.id, u.id))).rejects.toThrow();
    await expect(mkPod(db, 987_654_000)).rejects.toThrow();
  });
});

describe('deleteUserAccount by an admin', () => {
  it('deleteUserData: 409 with pods, otherwise deletes with an @admin audit row', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { status: 'suspended' });
    expect(await deleteUserData(deps, ADMIN, u.id, 'Checked by hand')).toEqual({ ok: false, status: 409, error: 'This user still has pods. Release or delete them first.' });
    await db.delete(pods).where(eq(pods.id, p.id));
    await db.insert(nameRequests).values(openRequest(u.id));
    expect(await deleteUserData(deps, ADMIN, u.id, 'Checked by hand')).toEqual({ ok: true });
    expect(await userRow(u.id)).toBeUndefined();
    const [row] = await deleteAudits(u.id);
    expect(row).toMatchObject({ userId: ADMIN.id, actor: '@boss', before: null, after: { user: u.id } });
    expect(await deleteUserData(deps, ADMIN, u.id, 'Checked by hand')).toEqual({ ok: false, status: 404, error: 'User not found.' });
  });

  it('refuses a banned user, with or without pods, so the ban never disappears silently', async () => {
    const u = await mkUser(db, { bannedAt: new Date(), banReason: 'spam' });
    expect(await deleteUserData(deps, ADMIN, u.id, 'Checked by hand')).toEqual({ ok: false, status: 409, error: 'Lift the ban first, with a reason.' });
    await mkPod(db, u.id, { status: 'suspended' });
    expect(await deleteUserData(deps, ADMIN, u.id, 'Checked by hand')).toEqual({ ok: false, status: 409, error: 'Lift the ban first, with a reason.' });
    expect(await userRow(u.id)).toBeDefined();
    expect(await deleteAudits(u.id)).toEqual([]);
  });
});

describe('deleteUserAccount by an admin: a user in the admins table', () => {
  it('is refused (only the owner changes admins, by hand), and nothing is written', async () => {
    const u = await mkUser(db);
    await addAdminRow(db, u.id, 'gitlab', '424242');
    expect(await deleteUserData(deps, ADMIN, u.id, 'Checked by hand')).toEqual({ ok: false, status: 409, error: 'This user is an admin. Only the owner can remove an admin, in the database.' });
    expect(await userRow(u.id)).toBeDefined();
    expect(await deleteAudits(u.id)).toEqual([]);
  });
});

describe('accountStatus', () => {
  it('banned flag for the My Pods page, null when the row is gone', async () => {
    const a = await mkUser(db);
    const b = await mkUser(db, { bannedAt: new Date(), banReason: 'x' });
    expect(await accountStatus(deps, a.id)).toEqual({ banned: false });
    expect(await accountStatus(deps, b.id)).toEqual({ banned: true });
    expect(await accountStatus(deps, 987_654_999)).toBeNull();
  });
});

describe('NS and email requests', () => {
  it('belong to pods (cascade), so an account with no pods has none left', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id);
    await db.insert(nsRequests).values({ podId: p.id, nameservers: ['ns1.example.net', 'ns2.example.net'], reason: 'reason text' });
    await db.insert(mxRequests).values({ podId: p.id, mailServers: [{ priority: 10, host: 'mx.example.net' }], provider: 'Zoho Mail', reason: 'reason text' });
    await db.delete(pods).where(eq(pods.id, p.id));
    expect(await db.select().from(nsRequests).where(eq(nsRequests.podId, p.id))).toEqual([]);
    expect(await db.select().from(mxRequests).where(eq(mxRequests.podId, p.id))).toEqual([]);
  });
});
