import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import type { Db } from '@/db/client';
import { dnsRecords } from '@/db/schema';
import { listPodsPage, podQuery } from '@/lib/admin/pod-list';
import { listUsersPage, userQuery } from '@/lib/admin/users';
import { auditQuery, listAuditPage } from '@/lib/admin/audit';
import { listReportsPage, reportQuery } from '@/lib/admin/reports';
import { journalQuery, listJournal } from '@/lib/admin/dns-ops';
import { param } from '@/app/(dash)/admin/shell';
import { NOW, makeDeps, mkPod, mkReport, mkUser } from './helpers';
import { truncateCascade } from '../helpers/admins';

/**
 * Admin list search with C0 control characters: Postgres text can't hold NUL, so a `q` with
 * "\u0000" used to reach ILIKE and fail the page (500). The parse step drops the controls and caps the length; the
 * results are those of the cleaned query.
 */

vi.mock('@/auth', () => ({ auth: async () => null }));

let db: Db;
beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(async () => {
  await truncateCascade(db, ['users', 'pods', 'abuse_reports', 'audit_log', 'dns_records']);
});

const NUL = '\u0000';

describe('admin search drops control characters', () => {
  it('param(): the page-level parameter has no C0 controls and is capped at 100', () => {
    expect(param({ q: `  ali${NUL}ce\u0007 ` }, 'q')).toBe('alice');
    expect(param({ q: [`${NUL}bob`, 'x'] }, 'q')).toBe('bob');
    expect(param({ q: 'y'.repeat(300) }, 'q')).toHaveLength(100);
  });

  it('Pods: podQuery cleans q; listPodsPage finds what the cleaned query finds', async () => {
    const u = await mkUser(db, { login: 'ctl-owner' });
    const p = await mkPod(db, u.id, { name: 'ctlpod' });
    const q = podQuery({ q: `ctl${NUL}pod\u001f` });
    expect(q.q).toBe('ctlpod');
    expect(podQuery({ q: `${NUL}`.repeat(5) + 'z'.repeat(300) }).q).toHaveLength(100);
    const r = await listPodsPage({ db }, q, NOW);
    expect(r.rows.map((x) => x.name)).toEqual([p.name]);
    const owner = await listPodsPage({ db }, podQuery({ q: `@${NUL}ctl-owner` }), NOW);
    expect(owner.rows.map((x) => x.name)).toEqual([p.name]);
    await expect(listPodsPage({ db }, podQuery({ q: NUL }), NOW)).resolves.toMatchObject({ total: 1 });
  });

  it('Users: userQuery cleans q; listUsersPage finds what the cleaned query finds', async () => {
    const u = await mkUser(db, { login: 'ctl-user' });
    const q = userQuery({ q: `@ctl${NUL}-user` });
    expect(q.q).toBe('ctl-user');
    expect(userQuery({ q: `${NUL}@x` }).q).toBe('x');
    expect(userQuery({ q: 'w'.repeat(300) }).q).toHaveLength(100);
    expect((await listUsersPage({ db }, q)).rows.map((x) => x.id)).toEqual([u.id]);
    expect((await listUsersPage({ db }, userQuery({ q: `${u.id}${NUL}` }))).rows.map((x) => x.id)).toEqual([u.id]);
    await expect(listUsersPage({ db }, userQuery({ q: NUL }))).resolves.toMatchObject({ total: 1 });
  });

  it('Audit: auditQuery cleans actor and pod; listAuditPage does not throw', async () => {
    const deps = makeDeps(db);
    await db.execute(sql`insert into audit_log (actor, action, pod_name, created_at) values ('@ctl-admin', 'pod.release', 'ctlpod', ${NOW})`);
    const q = auditQuery({ actor: `ctl${NUL}-admin`, pod: `ctl${NUL}pod` });
    expect(q).toMatchObject({ actor: '@ctl-admin', pod: 'ctlpod' });
    expect((await listAuditPage(deps, q)).total).toBe(1);
    await expect(listAuditPage(deps, auditQuery({ actor: NUL, pod: NUL, from: NUL, to: NUL, group: NUL, page: NUL }))).resolves.toMatchObject({ total: 1 });
  });

  it('Reports: no free text; control characters fall back to the defaults and the list loads', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id);
    await mkReport(db, p.name);
    const q = reportQuery({ status: `open${NUL}`, sort: NUL, dir: NUL, page: NUL });
    expect(q).toEqual({ status: 'open', sort: 'received', dir: 'desc', page: 1 });
    expect((await listReportsPage({ db }, q)).total).toBe(1);
  });

  it('DNS journal: journalQuery cleans q; listJournal finds what the cleaned query finds', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { name: 'ctljournal' });
    await db.insert(dnsRecords).values({ podId: p.id, name: 'ctljournal', type: 'CNAME', value: 'cname.vercel-dns.com' });
    const q = journalQuery({ q: `ctl${NUL}journal` });
    expect(q.q).toBe('ctljournal');
    expect(journalQuery({ q: NUL + 'v'.repeat(300) }).q).toHaveLength(100);
    expect((await listJournal({ db }, q)).total).toBe(1);
    await expect(listJournal({ db }, journalQuery({ q: NUL }))).resolves.toMatchObject({ total: 1 });
  });
});
