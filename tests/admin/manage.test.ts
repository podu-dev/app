import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import type { Db } from '@/db/client';
import { auditLog, nameRequests, pods, providerAccounts, reservedNames, users } from '@/db/schema';
import { checkName } from '@/lib/pods/service';
import { setPodLimit } from '@/lib/pods/limits';
import { deleteUserData, listUsersPage, userQuery } from '@/lib/admin/users';
import { releasePod, restorePod, resyncPod } from '@/lib/admin/pods';
import { listPodsPage, podQuery } from '@/lib/admin/pod-list';
import { auditQuery, listAuditPage } from '@/lib/admin/audit';
import { addOverride, listOverrides, removeOverride } from '@/lib/admin/reserved';
import { ADMIN, CNAME, auditActions, auditOf, makeDeps, mkLivePod, mkPod, mkUser, nm, podByName } from './helpers';

let db: Db;
let deps: ReturnType<typeof makeDeps>;
beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(() => {
  deps = makeDeps(db);
});

describe('users', () => {
  it('search by login (case-insensitive, wildcards escaped, @ ignored) or numeric id; pods count, limit and ban shown', async () => {
    const u = await mkUser(db, { login: 'Zed_Search', podLimit: 7, podLimitReason: 'friend', bannedAt: new Date(), banReason: 'spam' });
    await mkPod(db, u.id);
    await mkUser(db, { login: 'zedXsearch' });
    const r = await listUsersPage(deps, userQuery({ q: 'zed_s' }));
    expect(r.rows.map((x) => x.login)).toEqual(['Zed_Search']);
    expect(r.total).toBe(1);
    expect(r.rows[0]).toMatchObject({ id: u.id, pods: 1, podLimit: 7, podLimitReason: 'friend', effectiveLimit: 7, banned: true, banReason: 'spam' });
    expect(r.rows[0]).not.toHaveProperty('email');
    expect((await listUsersPage(deps, userQuery({ q: '@zed_search' }))).rows.map((x) => x.id)).toEqual([u.id]);
    expect((await listUsersPage(deps, userQuery({ q: String(u.id) }))).rows.map((x) => x.id)).toEqual([u.id]);
    expect((await listUsersPage(deps, userQuery({ q: '%' }))).rows).toEqual([]);
  });

  it('search also finds a login of any linked sign-in account (case-insensitive, wildcards escaped), once per user', async () => {
    const acct = (userId: number, provider: 'github' | 'gitlab', pid: string, login: string) => ({ userId, provider, providerAccountId: pid, login, accountCreatedAt: new Date('2020-01-01') });
    const u = await mkUser(db, { login: 'first-acct' });
    const other = await mkUser(db, { login: 'second-acct' });
    await db.insert(providerAccounts).values([
      acct(u.id, 'github', '77101', 'first-acct'),
      acct(u.id, 'gitlab', '77102', 'Lab_Login'),
      acct(other.id, 'gitlab', '77103', 'labXlogin'),
    ]);
    const ids = async (q: string) => (await listUsersPage(deps, userQuery({ q }))).rows.map((x) => x.id);
    expect(await ids('lab_l')).toEqual([u.id]);
    expect(await ids('@LAB_LOGIN')).toEqual([u.id]);
    expect(await ids('labx')).toEqual([other.id]);
    const both = await listUsersPage(deps, userQuery({ q: '-acct' }));
    expect(both.rows.map((x) => x.id).sort()).toEqual([u.id, other.id].sort());
    expect(both.total).toBe(2);
    expect(await ids('%')).toEqual([]);
  });

  it('pages of 25 with the total', async () => {
    for (let i = 0; i < 26; i++) await mkUser(db, { login: `pager-${i}` });
    const p1 = await listUsersPage(deps, userQuery({ q: 'pager-' }));
    expect(p1.rows).toHaveLength(25);
    expect(p1.total).toBe(26);
    const p2 = await listUsersPage(deps, userQuery({ q: 'pager-', page: '2' }));
    expect(p2.rows).toHaveLength(1);
  });

  it('set limit writes set_limit to the audit log (through setPodLimit)', async () => {
    const u = await mkUser(db);
    expect(await setPodLimit(deps, ADMIN, u.id, 10, 'Open-source org')).toEqual({ ok: true });
    const row = (await auditActions(db, 'set_limit')).at(-1);
    expect(row).toMatchObject({ actor: '@boss', userId: ADMIN.id, before: { podLimit: null }, after: { podLimit: 10, reason: 'Open-source org', user: u.id } });
  });

  it('delete user data: 409 with pods; otherwise the user row and open requests go, audit keeps only the id', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id);
    expect(await deleteUserData(deps, ADMIN, u.id, 'Checked by hand')).toEqual({ ok: false, status: 409, error: 'This user still has pods. Release or delete them first.' });
    await db.delete(auditLog).where(eq(auditLog.podName, p.name));
    await db.delete(pods).where(eq(pods.id, p.id));
    await db.insert(nameRequests).values({ name: nm('nq'), userId: u.id, reason: 'reason text here', host: 'vercel', records: CNAME });
    expect(await deleteUserData(deps, ADMIN, u.id, 'Checked by hand')).toEqual({ ok: true });
    expect(await db.select().from(users).where(eq(users.id, u.id))).toEqual([]);
    expect(await db.select().from(nameRequests).where(eq(nameRequests.userId, u.id))).toEqual([]);
    const row = (await auditActions(db, 'user_delete')).at(-1);
    expect(row).toMatchObject({ actor: '@boss', podName: null, before: null, after: { user: u.id, note: 'Checked by hand' } });
    expect(await deleteUserData(deps, ADMIN, u.id, 'Checked by hand')).toEqual({ ok: false, status: 404, error: 'User not found.' });
  });
});

describe('pods', () => {
  it('search by name or owner (contains, wildcards escaped) and state, with the owner login', async () => {
    const u = await mkUser(db, { login: 'srchowner' });
    const a = await mkPod(db, u.id, { name: 'srch-a1', status: 'active' });
    await mkPod(db, u.id, { name: 'srch-b1', status: 'suspended' });
    await mkPod(db, u.id, { name: 'xsrch-c1', status: 'active' });
    const now = new Date();
    expect((await listPodsPage(deps, podQuery({ q: 'srch-' }), now)).rows.map((p) => p.name).sort()).toEqual(['srch-a1', 'srch-b1', 'xsrch-c1']);
    const act = await listPodsPage(deps, podQuery({ q: 'srch-a', state: 'live' }), now);
    expect(act.rows).toEqual([expect.objectContaining({ name: a.name, owner: u.login, status: 'active', host: 'vercel', pointsAt: { type: 'CNAME', value: 'cname.vercel-dns.com' } })]);
    expect((await listPodsPage(deps, podQuery({ q: 'srch_' }), now)).rows).toEqual([]);
    expect((await listPodsPage(deps, podQuery({ q: '@srchowner' }), now)).total).toBe(3);
  });

  it('release a suspended pod: DNS removed, row gone, audit release with reason admin; others 409', async () => {
    const u = await mkUser(db);
    const p = await mkLivePod(deps, u.id);
    expect(await releasePod(deps, ADMIN, p.name, 'Checked by hand')).toEqual({ ok: false, status: 409, error: 'Only a taken-down pod can be released.' });
    await db.update(pods).set({ status: 'suspended' }).where(eq(pods.id, p.id));
    expect(await releasePod(deps, ADMIN, p.name, 'Checked by hand')).toEqual({ ok: true });
    expect(await podByName(db, p.name)).toBeUndefined();
    expect(deps.dns.sets.some((s) => s.podId === p.id)).toBe(false);
    const row = (await auditOf(db, p.name)).find((a) => a.action === 'release');
    expect(row).toMatchObject({ actor: '@boss', userId: ADMIN.id, before: { reason: 'admin', records: CNAME }, after: null });
    expect((await checkName(deps, p.name)).status).toBe('free');
    expect(await releasePod(deps, ADMIN, p.name, 'Checked by hand')).toEqual({ ok: false, status: 404, error: 'Pod not found.' });
  });

  it('release still deletes the row when the DNS delete fails (the journal keeps leftovers for the sync)', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { status: 'suspended' });
    deps.dns.failNext(1);
    expect(await releasePod(deps, ADMIN, p.name, 'Checked by hand')).toEqual({ ok: true });
    expect(await podByName(db, p.name)).toBeUndefined();
  });

  it('restore a suspended pod: pending then DNS re-applied (active), audit restore; banned owner 409', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { status: 'suspended' });
    expect(await restorePod(deps, ADMIN, p.name, 'Checked by hand')).toEqual({ ok: true, status: 'active' });
    expect((await podByName(db, p.name)).status).toBe('active');
    expect(deps.dns.sets.some((s) => s.podId === p.id)).toBe(true);
    expect((await auditOf(db, p.name)).find((a) => a.action === 'restore')).toMatchObject({ actor: '@boss', before: { status: 'suspended' }, after: { status: 'pending' } });
    expect(await restorePod(deps, ADMIN, p.name, 'Checked by hand')).toEqual({ ok: false, status: 409, error: 'Only a taken-down pod can be restored.' });

    const b = await mkUser(db, { bannedAt: new Date(), banReason: 'x' });
    const bp = await mkPod(db, b.id, { status: 'suspended' });
    expect(await restorePod(deps, ADMIN, bp.name, 'Checked by hand')).toEqual({ ok: false, status: 409, error: 'The owner is banned. Unban them first.' });
    expect((await podByName(db, bp.name)).status).toBe('suspended');
  });

  it('re-sync re-applies DNS for active/pending/broken pods and records the outcome; suspended 409', async () => {
    const u = await mkUser(db);
    const broken = await mkPod(db, u.id, { status: 'broken' });
    expect(await resyncPod(deps, ADMIN, broken.name)).toEqual({ ok: true, status: 'broken', dnsError: null });
    expect(deps.dns.sets.some((s) => s.podId === broken.id)).toBe(true);
    expect((await podByName(db, broken.name)).dnsSyncedAt).not.toBeNull();
    const pending = await mkPod(db, u.id, { status: 'pending' });
    deps.dns.failNext(1);
    expect(await resyncPod(deps, ADMIN, pending.name)).toEqual({ ok: true, status: 'pending', dnsError: 'Simulated DNS failure' });
    expect(await resyncPod(deps, ADMIN, pending.name)).toEqual({ ok: true, status: 'active', dnsError: null });
    expect((await auditOf(db, pending.name)).filter((a) => a.action === 'resync').map((a) => a.after)).toEqual([{ ok: false }, { ok: true }]);
    const s = await mkPod(db, u.id, { status: 'suspended' });
    expect(await resyncPod(deps, ADMIN, s.name)).toEqual({ ok: false, status: 409, error: 'Only a live, pending, broken or reserved pod can be re-synced.' });
  });
});

describe('audit log', () => {
  it('newest first, 50 per page with the total, filter by pod or actor', async () => {
    const pod = nm('aud');
    await db.insert(auditLog).values(Array.from({ length: 130 }, (_, i) => ({ actor: i % 2 ? '@zzodd' : 'system', action: 'scan', podName: pod, after: { i } })));
    const p1 = await listAuditPage(deps, auditQuery({ pod: pod.toUpperCase() }));
    expect(p1.rows).toHaveLength(50);
    expect(p1.total).toBe(130);
    expect(p1.rows[0].after).toEqual({ i: 129 });
    expect(p1.rows.map((r) => r.id)).toEqual([...p1.rows.map((r) => r.id)].sort((a, b) => b - a));
    const p3 = await listAuditPage(deps, auditQuery({ pod, page: '3' }));
    expect(p3.rows).toHaveLength(30);
    const odd = await listAuditPage(deps, auditQuery({ pod, actor: 'zzodd' }));
    expect(odd.total).toBe(65);
    expect(odd.rows.every((r) => r.actor === '@zzodd')).toBe(true);
    expect((await listAuditPage(deps, auditQuery({ pod, actor: '@ZZodd' }))).total).toBe(65);
  });
});

describe('reserved overrides', () => {
  it('add blocks a free name in checkName; remove frees it; both audited', async () => {
    const name = nm('rsv');
    expect((await checkName(deps, name)).status).toBe('free');
    expect(await addOverride(deps, ADMIN, { name, action: 'add', reason: 'Kept for a partner', match: 'exact' })).toEqual({ ok: true });
    expect((await checkName(deps, name)).status).toBe('reserved');
    expect((await listOverrides(deps)).find((o) => o.name === name)).toMatchObject({ action: 'add', reason: 'Kept for a partner', match: 'exact' });
    expect(await addOverride(deps, ADMIN, { name, action: 'add', reason: 'Again please', match: 'exact' })).toEqual({ ok: false, status: 409, error: 'That name already has an override.' });
    expect((await auditActions(db, 'reserved_add')).at(-1)).toMatchObject({ actor: '@boss', podName: name, after: { name, action: 'add', reason: 'Kept for a partner', match: 'exact' } });

    for (const note of ['', '  ab  ', 'x'.repeat(501)]) {
      expect(await removeOverride(deps, ADMIN, name, note)).toEqual({ ok: false, status: 400, error: 'Write a note of 3 to 500 characters.' });
    }
    expect((await checkName(deps, name)).status).toBe('reserved');
    expect(await removeOverride(deps, ADMIN, name, '  Partner gave it up  ')).toEqual({ ok: true });
    expect((await checkName(deps, name)).status).toBe('free');
    expect((await auditActions(db, 'reserved_remove')).at(-1)).toMatchObject({
      podName: name,
      before: { name, action: 'add', reason: 'Kept for a partner', category: null, match: 'exact' },
      after: { note: 'Partner gave it up' },
    });
    expect(await removeOverride(deps, ADMIN, name, 'Partner gave it up')).toEqual({ ok: false, status: 404, error: 'No override for that name.' });
  });

  it('allow lifts a code-list block for that name', async () => {
    expect((await checkName(deps, 'github')).status).toBe('reserved');
    expect(await addOverride(deps, ADMIN, { name: 'github', action: 'allow', reason: 'Owner approved', match: 'exact' })).toEqual({ ok: true });
    expect((await checkName(deps, 'github')).status).toBe('free');
    await removeOverride(deps, ADMIN, 'github', 'Test done');
  });

  it('refuses allow for technical and offensive names, bad names and bad reasons; nothing stored', async () => {
    for (const name of ['wpad', 'ns1', 'www', 'localhost']) {
      expect(await addOverride(deps, ADMIN, { name, action: 'allow', reason: 'Owner approved', match: 'exact' })).toEqual({ ok: false, status: 400, error: 'Technical names can never be allowed.' });
    }
    expect(await addOverride(deps, ADMIN, { name: 'fuck', action: 'allow', reason: 'Owner approved', match: 'exact' })).toEqual({ ok: false, status: 400, error: 'Offensive names can never be allowed.' });
    expect(await addOverride(deps, ADMIN, { name: 'xn--abc', action: 'allow', reason: 'Owner approved', match: 'exact' })).toMatchObject({ status: 400 });
    expect(await addOverride(deps, ADMIN, { name: '-bad', action: 'add', reason: 'Owner approved', match: 'exact' })).toMatchObject({ status: 400 });
    expect(await addOverride(deps, ADMIN, { name: 'okname', action: 'add', reason: 'no', match: 'exact' })).toEqual({ ok: false, status: 400, error: 'Give a reason of 3 to 200 characters.' });
    const stored = await db.select().from(reservedNames);
    expect(stored.map((r) => r.name)).not.toContain('wpad');
    expect(stored.map((r) => r.name)).not.toContain('okname');
  });
});
