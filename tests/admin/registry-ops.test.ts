/**
 * Admin loaders: Admin › Pods (state filter = podState, search, sort whitelist, LIKE escaping, pager bounds), one pod's
 * detail, Users (filters, sort), Audit (filters, dates, plain-words text), Reserved names (category, explainName).
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import type { Db } from '@/db/client';
import { auditLog, dnsRecords, mxRequests, nameRequests, pods, reservedNames, sharedTxt, users } from '@/db/schema';
import { listPodsPage, podQuery, POD_FILTERS, PODS_PAGE, stateWhere } from '@/lib/admin/pod-list';
import { getAdminPodDetail } from '@/lib/admin/pod-detail';
import { listUsersPage, userQuery } from '@/lib/admin/users';
import { auditQuery, listAuditPage } from '@/lib/admin/audit';
import { auditKind, auditTarget, auditText } from '@/lib/admin/audit-text';
import { addOverride, checkReservedName, CODE_GROUPS, listOverrides } from '@/lib/admin/reserved';
import { buildOverrides, classifyName, explainName } from '@/lib/pods/policy';
import { podState, type PodStateKey } from '@/lib/pods/lifecycle';
import { ADMIN, DAY, NOW, daysAgo, makeDeps, mkPod, mkReport, mkUser, nm } from './helpers';

let db: Db;
let deps: ReturnType<typeof makeDeps>;
beforeAll(async () => {
  db = await createTestDb();
  await db.insert(users).values({ id: ADMIN.id, login: ADMIN.login, ghCreatedAt: daysAgo(900) });
});
beforeEach(() => {
  deps = makeDeps(db);
});

describe('podQuery: URL parsing', () => {
  it('unknown state, sort and dir fall back; the sort is a whitelist', () => {
    expect(podQuery({})).toEqual({ q: '', state: 'all', sort: 'claimed', dir: 'desc', page: 1 });
    expect(podQuery({ state: 'pending', sort: 'id; drop table pods', dir: 'sideways' })).toEqual({ q: '', state: 'all', sort: 'claimed', dir: 'desc', page: 1 });
    expect(podQuery({ sort: 'name' }).dir).toBe('asc');
    expect(podQuery({ sort: 'release', dir: 'desc' })).toMatchObject({ sort: 'release', dir: 'desc' });
    expect(podQuery({ q: '  Alice  ' }).q).toBe('alice');
    expect(podQuery({ q: 'x'.repeat(300) }).q).toHaveLength(100);
  });

  it('page bounds: only 1–999999; anything else is page 1', () => {
    for (const p of ['0', '-1', 'abc', '1.5', '1e3', '1000000', ' 2', '']) expect(podQuery({ page: p }).page, p).toBe(1);
    expect(podQuery({ page: '999999' }).page).toBe(999999);
  });
});

describe('Admin › Pods list', () => {
  const STATUSES = ['reserved', 'pending', 'active', 'broken', 'suspended', 'deleting'] as const;
  const ERRORS = [null, 'timeout', 'permanent: Invalid record set'];
  const SCANS = [null, { at: NOW.toISOString(), safe_browsing: false, resolves: true, reaches: true }, { at: NOW.toISOString(), safe_browsing: false, resolves: true, reaches: false }];
  let owner: number;
  const names: string[] = [];

  beforeAll(async () => {
    owner = (await mkUser(db, { login: 'state-owner' })).id;
    for (const status of STATUSES)
      for (const dnsError of ERRORS)
        for (const lastScan of SCANS) {
          const p = await mkPod(db, owner, {
            name: nm('st'),
            status,
            dnsError,
            lastScan,
            host: status === 'reserved' ? null : 'vercel',
            records: status === 'reserved' ? {} : { '@': { CNAME: 'cname.vercel-dns.com' } },
            reservedUntil: status === 'reserved' ? new Date(NOW.getTime() + 3 * DAY) : null,
          });
          names.push(p.name);
        }
  });

  it('the SQL state filter puts every pod where podState does, for every status × error × scan', async () => {
    const rows = await db.select().from(pods).where(eq(pods.userId, owner));
    expect(rows).toHaveLength(STATUSES.length * ERRORS.length * SCANS.length);
    const keys: PodStateKey[] = ['reserved', 'setting-up', 'live', 'not-reaching', 'needs-attention', 'suspended', 'deleting'];
    for (const key of keys) {
      const sqlNames = (await db.select({ name: pods.name }).from(pods).where(stateWhere(key))).map((r) => r.name).filter((n) => names.includes(n)).sort();
      const jsNames = rows.filter((r) => podState(r, NOW).key === key).map((r) => r.name).sort();
      expect(sqlNames, key).toEqual(jsNames);
    }
  });

  it('counts per state come from podState and add up to all', async () => {
    const r = await listPodsPage(deps, podQuery({ q: '@state-owner' }), NOW);
    expect(r.total).toBe(54);
    const sum = POD_FILTERS.filter((f) => f !== 'all').reduce((n, f) => n + r.counts[f], 0);
    expect(sum).toBe(r.counts.all);
  });

  it('a reserved row carries its days left and release date (the countdown)', async () => {
    const r = await listPodsPage(deps, podQuery({ q: '@state-owner', state: 'reserved' }), NOW);
    expect(r.rows.length).toBeGreaterThan(0);
    for (const p of r.rows) {
      expect(p.state).toMatchObject({ key: 'reserved', daysLeft: 3 });
      expect(p.reservedUntil).toBe(new Date(NOW.getTime() + 3 * DAY).toISOString());
      expect(p.pointsAt).toBeNull();
    }
  });

  it('pages of 25 within the total; a page past the end is empty', async () => {
    const q = podQuery({ q: '@state-owner', sort: 'name' });
    const p1 = await listPodsPage(deps, q, NOW);
    expect(p1.rows).toHaveLength(PODS_PAGE);
    const p3 = await listPodsPage(deps, { ...q, page: 3 }, NOW);
    expect(p3.rows).toHaveLength(54 - 2 * PODS_PAGE);
    expect((await listPodsPage(deps, { ...q, page: 99 }, NOW)).rows).toEqual([]);
    const all = [...p1.rows, ...(await listPodsPage(deps, { ...q, page: 2 }, NOW)).rows, ...p3.rows].map((p) => p.name);
    expect(all).toEqual([...all].sort());
    expect(new Set(all).size).toBe(54);
  });

  it('sort by name descending and by release date (reserved first, soonest first)', async () => {
    const u = await mkUser(db, { login: 'rel-owner' });
    const late = await mkPod(db, u.id, { name: 'rel-late', status: 'reserved', host: null, records: {}, reservedUntil: new Date(NOW.getTime() + 9 * DAY) });
    const soon = await mkPod(db, u.id, { name: 'rel-soon', status: 'reserved', host: null, records: {}, reservedUntil: new Date(NOW.getTime() + 1 * DAY) });
    await mkPod(db, u.id, { name: 'rel-live', status: 'active' });
    const rel = await listPodsPage(deps, podQuery({ q: '@rel-owner', sort: 'release' }), NOW);
    expect(rel.rows.map((p) => p.name)).toEqual([soon.name, late.name, 'rel-live']);
    const desc = await listPodsPage(deps, podQuery({ q: '@rel-owner', sort: 'name', dir: 'desc' }), NOW);
    expect(desc.rows.map((p) => p.name)).toEqual(['rel-soon', 'rel-live', 'rel-late']);
  });

  it('LIKE wildcards in the search are literal', async () => {
    const u = await mkUser(db, { login: 'pct_owner' });
    await mkPod(db, u.id, { name: 'likeab' });
    expect((await listPodsPage(deps, podQuery({ q: 'like%' }), NOW)).total).toBe(0);
    expect((await listPodsPage(deps, podQuery({ q: '_ikeab' }), NOW)).total).toBe(0);
    expect((await listPodsPage(deps, podQuery({ q: '@pct_' }), NOW)).total).toBe(1);
    expect((await listPodsPage(deps, podQuery({ q: '@pctx' }), NOW)).total).toBe(0);
  });
});

describe('Admin › Pods › one pod', () => {
  it('null for an unknown name', async () => {
    expect(await getAdminPodDetail(deps, 'no-such-pod', NOW)).toBeNull();
  });

  it('the full record: sync state per record from the journal, journal rows, shared values, reports, requests, audit and actions', async () => {
    const u = await mkUser(db, { login: 'detail-owner', podLimit: 8, podLimitReason: 'club' });
    const p = await mkPod(db, u.id, { host: 'server', records: { '@': { A: ['203.0.113.7', '203.0.113.8'] } }, pointedAt: daysAgo(9) });
    await db.insert(dnsRecords).values({ podId: p.id, type: 'A', name: p.name, value: '203.0.113.7', writtenAt: daysAgo(9) });
    await db.insert(sharedTxt).values({ podId: p.id, label: '_vercel', value: `vc-domain-verify=${p.name}.podu.dev,1a2b`, expiresAt: new Date(NOW.getTime() + 5 * DAY) });
    const rep = await mkReport(db, p.name);
    await db.insert(mxRequests).values({ podId: p.id, mailServers: [{ priority: 10, host: 'mx.zoho.eu' }], provider: 'Zoho', reason: 'team mail', createdAt: daysAgo(2) });
    await db.insert(nameRequests).values({ name: p.name, userId: u.id, reason: 'old request', status: 'rejected', decidedBy: '@boss', decisionNote: 'Brand', decidedAt: daysAgo(20), createdAt: daysAgo(21) });
    await db.insert(auditLog).values({ userId: ADMIN.id, actor: '@boss', action: 'resync', podName: p.name, after: { ok: true }, createdAt: daysAgo(1) });

    const d = (await getAdminPodDetail(deps, p.name.toUpperCase(), NOW, { journaled: true }))!;
    expect(d.owner).toEqual({ id: u.id, login: 'detail-owner', banned: false, podLimit: 8, pods: 1 });
    expect(d.records.map((r) => [r.value, r.sync.kind])).toEqual([
      ['203.0.113.7', 'live'],
      ['203.0.113.8', 'waiting'],
    ]);
    expect(d.journal.map((j) => j.value)).toEqual(['203.0.113.7']);
    expect(d.shared.map((v) => v.name)).toEqual(['_vercel.podu.dev']);
    expect(d.reports.map((r) => r.id)).toEqual([rep.id]);
    expect(d.requests.map((r) => [r.kind, r.status])).toEqual([
      ['mx', 'open'],
      ['name', 'rejected'],
    ]);
    expect(d.requests[0].summary).toBe('Zoho: mx.zoho.eu');
    expect(d.audit.map((a) => a.action)).toEqual(['resync']);
    expect(d.actions).toEqual({ resync: true, takedown: true, restore: false, release: false });
    expect(d.pod.dnsError).toBeNull();
  });

  it('a custom TXT record is listed with its typed name like any other TXT record', async () => {
    const u = await mkUser(db, { login: 'custom-owner' });
    const p = await mkPod(db, u.id, { host: 'vercel', records: { '@': { CNAME: 'cname.vercel-dns.com' }, _myservice: { TXT: ['token=1'] } } });
    const d = (await getAdminPodDetail(deps, p.name, NOW))!;
    expect(d.records.map((r) => [r.type, r.name, r.value])).toEqual([
      ['CNAME', p.name, 'cname.vercel-dns.com'],
      ['TXT', `_myservice.${p.name}`, 'token=1'],
    ]);
  });

  it('taken down: records marked out of DNS; restore only while the owner is not banned; the error is capped', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { status: 'suspended', dnsError: 'permanent: ' + 'x'.repeat(400) });
    const d = (await getAdminPodDetail(deps, p.name, NOW))!;
    expect(d.records.every((r) => r.sync.kind === 'removed')).toBe(true);
    expect(d.actions).toEqual({ resync: false, takedown: false, restore: true, release: true });
    expect(d.pod.dnsError?.permanent).toBe(true);
    expect(d.pod.dnsError?.text.length).toBe(301);
    await db.update(users).set({ bannedAt: NOW, banReason: 'spam' }).where(eq(users.id, u.id));
    expect((await getAdminPodDetail(deps, p.name, NOW))!.actions).toMatchObject({ restore: false, release: true });
  });
});

describe('Admin › Users list', () => {
  it('query: unknown filter/sort fall back; @ dropped; page bounds', () => {
    expect(userQuery({})).toEqual({ q: '', filter: 'all', sort: 'joined', dir: 'desc', page: 1 });
    expect(userQuery({ q: '@octo', filter: 'admins', sort: 'email', page: '0' })).toEqual({ q: 'octo', filter: 'all', sort: 'joined', dir: 'desc', page: 1 });
  });

  it('filters banned and personal limit; sorts by pods and by last sign-in (never = oldest)', async () => {
    const a = await mkUser(db, { login: 'flt-a', bannedAt: NOW, banReason: 'spam', lastLoginAt: daysAgo(3) });
    const b = await mkUser(db, { login: 'flt-b', podLimit: 9, podLimitReason: 'club', lastLoginAt: daysAgo(1) });
    const c = await mkUser(db, { login: 'flt-c' });
    await mkPod(db, b.id);
    await mkPod(db, b.id);
    await mkPod(db, a.id);
    const ids = async (raw: Parameters<typeof userQuery>[0]) => (await listUsersPage(deps, userQuery({ q: 'flt-', ...raw }))).rows.map((r) => r.id);
    expect(await ids({ filter: 'banned' })).toEqual([a.id]);
    expect(await ids({ filter: 'limit' })).toEqual([b.id]);
    expect(await ids({ sort: 'pods' })).toEqual([b.id, a.id, c.id]);
    expect(await ids({ sort: 'seen' })).toEqual([b.id, a.id, c.id]);
    expect(await ids({ sort: 'seen', dir: 'asc' })).toEqual([c.id, a.id, b.id]);
    expect(await ids({ sort: 'login', dir: 'desc' })).toEqual([c.id, b.id, a.id]);
    const row = (await listUsersPage(deps, userQuery({ q: 'flt-b' }))).rows[0];
    expect(row).toMatchObject({ pods: 2, effectiveLimit: 9 });
    expect(JSON.stringify(row)).not.toContain('@example.com');
  });
});

describe('Admin › Audit log', () => {
  it('query: real dates only, a known kind, a valid pod name; actor normalised', () => {
    expect(auditQuery({ from: '2027-02-30', to: '2027-13-01', group: 'secrets', pod: '../x', actor: 'Octo' })).toEqual({ actor: '@octo', group: 'all', pod: '', from: '', to: '', page: 1 });
    expect(auditQuery({ from: '2027-02-28', to: '2027-03-01', group: 'users', pod: 'Alice', actor: 'system' })).toMatchObject({ from: '2027-02-28', to: '2027-03-01', group: 'users', pod: 'alice', actor: 'system' });
  });

  it('filters by kind and an inclusive date range (UTC days)', async () => {
    const pod = nm('dt');
    await db.insert(auditLog).values([
      { actor: '@boss', userId: ADMIN.id, action: 'takedown', podName: pod, after: { reason: 'admin', note: 'Phishing' }, createdAt: new Date('2027-02-27T23:59:00Z') },
      { actor: '@boss', userId: ADMIN.id, action: 'restore', podName: pod, after: { status: 'pending', note: 'Appeal' }, createdAt: new Date('2027-02-28T00:00:00Z') },
      { actor: 'system', action: 'reserve_reminder', podName: pod, after: { daysLeft: 7 }, createdAt: new Date('2027-03-01T23:59:59Z') },
      { actor: 'system', action: 'reserve_reminder', podName: pod, after: { daysLeft: 1 }, createdAt: new Date('2027-03-02T00:00:00Z') },
    ]);
    const acts = async (raw: Parameters<typeof auditQuery>[0]) => (await listAuditPage(deps, auditQuery({ pod, ...raw }))).rows.map((r) => r.action);
    expect(await acts({ from: '2027-02-28', to: '2027-03-01' })).toEqual(['reserve_reminder', 'restore']);
    expect(await acts({ group: 'moderation' })).toEqual(['restore', 'takedown']);
    expect(await acts({ group: 'releases', to: '2027-03-01' })).toEqual(['reserve_reminder']);
  });

  it('looks up the logins named in user rows', async () => {
    const u = await mkUser(db, { login: 'banned-one' });
    await db.insert(auditLog).values({ actor: '@boss', userId: ADMIN.id, action: 'ban', after: { reason: 'ban', note: 'Spam pages', user: u.id, pods: ['a', 'b'] } });
    const r = await listAuditPage(deps, auditQuery({ group: 'users' }));
    const row = r.rows.find((x) => x.action === 'ban')!;
    expect(auditText(row, r.logins)).toBe('Banned @banned-one and took down 2 pods. Reason: Spam pages');
    expect(auditTarget(row, r.logins)).toEqual({ kind: 'user', text: '@banned-one' });
  });
});

describe('audit rows in plain words', () => {
  const row = (action: string, before: unknown, after: unknown, o: { actor?: string; userId?: number | null; podName?: string | null } = {}) => ({
    id: 1,
    at: NOW.toISOString(),
    actor: o.actor ?? '@boss',
    userId: o.userId === undefined ? 1 : o.userId,
    action,
    podName: o.podName === undefined ? 'alice' : o.podName,
    before,
    after,
  });

  it.each([
    [row('claim', null, { reservedUntil: '2027-03-15T12:00:00.000Z' }, { actor: '@octo', userId: 9 }), 'Claimed it. Point it by 15 Mar 2027.'],
    [row('update', { host: null, records: {} }, { host: 'vercel', records: { '@': { CNAME: 'x.vercel-dns.com' } } }, { actor: '@octo', userId: 9 }), 'Pointed it at x.vercel-dns.com.'],
    [row('takedown', null, { reason: 'report', note: 'Bank phishing', report: 3 }), 'Taken down after report 3. Reason: Bank phishing'],
    [row('takedown', null, { reason: 'safe_browsing' }, { actor: 'system', userId: null }), 'Taken down: Google Safe Browsing flagged it.'],
    [row('release', { reason: 'admin', note: 'Owner asked' }, null), 'Released by an admin. Reason: Owner asked'],
    [row('release', { reason: 'unpointed' }, null, { actor: 'system', userId: null }), 'Released: it was not pointed within 14 days.'],
    [row('restore', { status: 'suspended' }, { status: 'reserved', note: 'Appeal' }), 'Restored, reserved again with a fresh 14-day clock. Reason: Appeal'],
    [row('set_limit', { podLimit: null }, { podLimit: 10, reason: 'Coding club', user: 404 }, { podName: null }), 'Set the pod limit of a deleted account to 10 (was the default). Reason: Coding club'],
    [row('reserved_add', null, { name: 'bank', action: 'add', reason: 'Phishing magnet', category: 'brand', match: 'token' }, { podName: 'bank' }), 'Reserved bank (brand, also as a hyphen part). Reason: Phishing magnet'],
    [row('reserved_add', null, { name: 'bank', action: 'add', reason: 'brand: Phishing magnet', match: 'token' }, { podName: 'bank' }), 'Reserved bank (also as a hyphen part). Reason: brand: Phishing magnet'],
    [row('reserved_remove', { name: 'bank', action: 'add', reason: 'Phishing magnet', category: 'brand', match: 'token' }, { note: 'Partner signed up' }, { podName: 'bank' }), 'Removed the override for bank. Reason: Partner signed up'],
    [row('reserved_remove', { name: 'bank', action: 'add', reason: 'x', match: 'token' }, null, { podName: 'bank' }), 'Removed the override for bank.'],
    [row('reserved_add', null, { name: 'github', action: 'allow', reason: 'Owner approved', match: 'exact' }, { podName: 'github' }), 'Allowed github, lifting the built-in block. Reason: Owner approved'],
    [row('report_dismiss', null, { report: 7, note: 'Not abuse' }), 'Dismissed report 7. Note: Not abuse'],
    [row('mail_test', null, { outcome: 'send_as_denied' }, { podName: null }), 'Sent a test email: Exchange refused the From address.'],
    [row('user_delete', null, { user: 5 }, { actor: 'self', userId: 5, podName: null }), 'The user deleted their own account.'],
    [row('notify_settings', { notifyHealth: true }, { notifyHealth: false }, { actor: '@octo', userId: 9, podName: null }), 'Changed email settings: health alerts off.'],
    [row('notify_settings', { notifyHealth: false }, { notifyHealth: true }, { actor: '@octo', userId: 9, podName: null }), 'Changed email settings: health alerts on.'],
    [row('notify_settings', null, null, { actor: '@octo', userId: 9, podName: null }), 'Changed email settings.'],
    [row('some_new_thing', null, null), 'Some new thing.'],
  ])('%#: %s', (r, text) => {
    expect(auditText(r)).toBe(text);
  });

  it('never prints JSON, tokens or a provider error', () => {
    const r = row('update_failed', { records: {} }, { records: {}, error: 'https://api.example/secret?token=abc' }, { actor: '@octo', userId: 9 });
    expect(auditText(r)).toBe('A change was refused by DNS. The earlier records were kept.');
    expect(auditText(row('mail_needs_reconnect', null, { mailbox: 'hello@podu.dev', code: 'invalid_grant' }, { podName: null }))).not.toMatch(/invalid_grant|\{/);
  });

  it('kinds: take down and ban are bad, failures warn, the rest outline', () => {
    expect(auditKind('takedown')).toEqual({ word: 'Take down', tone: 'bad' });
    expect(auditKind('update_failed').tone).toBe('warn');
    expect(auditKind('claim')).toEqual({ word: 'Claim', tone: 'outline' });
    expect(auditKind('notify_settings')).toEqual({ word: 'Email settings', tone: 'outline' });
    expect(auditKind('zzz')).toEqual({ word: 'Other', tone: 'outline' });
  });
});

describe('Reserved names', () => {
  it('buildOverrides reads the category column; the reason is never parsed, so a row without a category blocks as platform', () => {
    const o = buildOverrides([
      { name: 'cat-brand', action: 'add', reason: 'Phishing magnet', category: 'brand', match: 'token' },
      { name: 'cat-generic', action: 'add', reason: 'Common word', category: 'generic', match: 'exact' },
      { name: 'old-prefix', action: 'add', reason: 'generic: common word', category: null, match: 'exact' },
      { name: 'old-word', action: 'add', reason: 'generic', match: 'exact' },
      { name: 'free-text', action: 'add', reason: 'Kept for a partner', category: null, match: 'exact' },
      { name: 'odd-cat', action: 'add', reason: 'x', category: 'weird', match: 'exact' },
    ]);
    expect(o.adds.get('cat-brand')).toEqual({ reason: 'brand', match: 'token' });
    expect(o.adds.get('cat-generic')).toEqual({ reason: 'generic', match: 'exact' });
    for (const n of ['old-prefix', 'old-word', 'free-text', 'odd-cat']) expect(o.adds.get(n), n).toEqual({ reason: 'platform', match: 'exact' });
    expect(classifyName('cat-generic', o).kind).toBe('request');
    // A reason that starts with "generic:" is free text now: the name stays blocked.
    expect(classifyName('old-prefix', o).kind).toBe('blocked');
    expect(explainName('old-prefix', o)).toMatchObject({ rule: 'listed', entry: { reason: 'platform', source: 'override' } });
  });

  it('explainName gives the same verdict as classifyName and names the rule', () => {
    const o = buildOverrides([
      { name: 'zebracorp', action: 'add', reason: 'Partner', category: 'brand', match: 'token' },
      { name: 'github', action: 'allow', reason: 'ok' },
      { name: 'snowcone', action: 'add', reason: 'word', category: 'generic', match: 'exact' },
    ]);
    const cases: [string, string][] = [
      ['-bad', 'format'],
      ['xn--abc', 'idn'],
      ['www', 'technical'],
      ['github', 'allowed'],
      ['paypal', 'listed'],
      ['zebracorp', 'listed'],
      ['zebracorp-login', 'lookalike'],
      ['ab', 'two-letter'],
      ['snowcone', 'generic'],
      ['my-cool-site', 'free'],
    ];
    for (const [name, rule] of cases) {
      const e = explainName(name, o);
      expect(e.rule, name).toBe(rule);
      expect(e.verdict, name).toEqual(classifyName(name, o));
    }
    expect(explainName('zebracorp', o).entry).toEqual({ reason: 'brand', match: 'token', source: 'override' });
    expect(explainName('paypal', o).entry?.source).toBe('code');
  });

  it('addOverride stores the category in its column and the reason as typed; a brand blocks look-alikes; bad input refused', async () => {
    const name = nm('zz');
    expect(await addOverride(deps, ADMIN, { name, action: 'add', category: 'brand', match: 'token', reason: '  Partner brand  ' })).toEqual({ ok: true });
    expect((await db.select().from(reservedNames).where(eq(reservedNames.name, name)))[0]).toMatchObject({ reason: 'Partner brand', category: 'brand' });
    expect((await listOverrides(deps)).find((o) => o.name === name)).toMatchObject({ category: 'brand', reason: 'Partner brand' });
    const [audit] = await db.select().from(auditLog).where(eq(auditLog.podName, name));
    expect(audit).toMatchObject({ action: 'reserved_add', after: { name, action: 'add', reason: 'Partner brand', category: 'brand', match: 'token' } });
    expect((await checkReservedName(deps, `${name}-login`)).rule).toBe('lookalike');
    const c = await checkReservedName(deps, name.toUpperCase());
    expect(c).toMatchObject({ name, rule: 'listed', verdict: { kind: 'blocked' }, pod: null, openRequest: false });
    expect(c.override).toMatchObject({ category: 'brand', reason: 'Partner brand' });
    const colon = nm('zz');
    expect(await addOverride(deps, ADMIN, { name: colon, action: 'add', match: 'exact', reason: 'generic: looks like a category' })).toEqual({ ok: true });
    expect((await listOverrides(deps)).find((o) => o.name === colon)).toMatchObject({ category: null, reason: 'generic: looks like a category' });
    expect((await checkReservedName(deps, colon)).verdict.kind).toBe('blocked');
    const bad = nm('zz');
    expect(await addOverride(deps, ADMIN, { name: bad, action: 'allow', category: 'brand', match: 'exact', reason: 'nope' })).toMatchObject({ ok: false, status: 400 });
    expect(await addOverride(deps, ADMIN, { name: bad, action: 'add', category: 'technical' as never, match: 'exact', reason: 'nope' })).toMatchObject({ ok: false, status: 400 });
    expect(await addOverride(deps, ADMIN, { name: bad, action: 'add', category: 'brand', match: 'exact', reason: 'x'.repeat(201) })).toMatchObject({ ok: false, status: 400 });
    expect(await addOverride(deps, ADMIN, { name: bad, action: 'add', category: 'brand', match: 'exact', reason: 'ab' })).toMatchObject({ ok: false, status: 400 });
    expect(await db.select().from(reservedNames).where(eq(reservedNames.name, bad))).toEqual([]);
    expect(await addOverride(deps, ADMIN, { name: bad, action: 'add', category: 'brand', match: 'exact', reason: 'x'.repeat(200) })).toEqual({ ok: true });
  });

  it('checkReservedName reports a pod holding the name and an open request', async () => {
    const u = await mkUser(db, { login: 'holder' });
    const p = await mkPod(db, u.id);
    await db.insert(nameRequests).values({ name: p.name, userId: u.id, reason: 'mine' });
    expect(await checkReservedName(deps, p.name)).toMatchObject({ rule: 'free', pod: { owner: 'holder', status: 'active' }, openRequest: true });
  });

  it('the code list groups: technical first, generic is on request, every name once', () => {
    expect(CODE_GROUPS[0].category).toBe('technical');
    expect(CODE_GROUPS[0].names).toContain('dash');
    expect(CODE_GROUPS.find((g) => g.category === 'generic')?.requestOnly).toBe(true);
    const all = CODE_GROUPS.flatMap((g) => g.names);
    expect(new Set(all).size).toBe(all.length);
  });
});
