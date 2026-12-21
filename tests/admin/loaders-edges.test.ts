/**
 * Admin loaders and the name policy: edge cases beyond the main loader tests.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb } from '../helpers/db';
import type { Db } from '@/db/client';
import { auditLog, users } from '@/db/schema';
import { auditQuery, listAuditPage } from '@/lib/admin/audit';
import { listPodsPage, podQuery } from '@/lib/admin/pod-list';
import { listUsersPage, userQuery } from '@/lib/admin/users';
import { ADMIN, NOW, daysAgo, makeDeps, mkPod, mkUser, nm } from './helpers';

let db: Db;
let deps: ReturnType<typeof makeDeps>;
beforeAll(async () => {
  db = await createTestDb();
  await db.insert(users).values({ id: ADMIN.id, login: ADMIN.login, ghCreatedAt: daysAgo(900) });
});
beforeEach(() => {
  deps = makeDeps(db);
});

describe('Audit log: actor filter and GitHub login case', () => {
  it('finds rows of a mixed-case login (actors are stored as "@" + the GitHub login, case kept)', async () => {
    const pod = nm('case');
    // As src/lib/pods/service.ts writes them: '@' + u.login, and GitHub logins keep their case.
    await db.insert(auditLog).values({ actor: '@OctoCat', userId: 77, action: 'claim', podName: pod, after: {}, createdAt: NOW });
    for (const actor of ['OctoCat', '@OctoCat', 'octocat', '@octocat']) {
      const r = await listAuditPage(deps, auditQuery({ actor, pod }));
      expect(r.rows.map((x) => x.actor), actor).toEqual(['@OctoCat']);
    }
  });
});

describe('Pods and users search: LIKE wildcards are literal', () => {
  it('% and _ in the search match only themselves', async () => {
    const u = await mkUser(db, { login: 'wild_card' });
    await mkPod(db, u.id, { name: nm('wq') });
    const other = await mkUser(db, { login: 'wildxcard' });
    await mkPod(db, other.id, { name: nm('wq') });
    const pods = await listPodsPage(deps, podQuery({ q: '@wild_card' }), NOW);
    expect(pods.rows.map((p) => p.owner)).toEqual(['wild_card']);
    expect((await listPodsPage(deps, podQuery({ q: '%' }), NOW)).total).toBe(0);
    const us = await listUsersPage(deps, userQuery({ q: 'wild_card' }));
    expect(us.rows.map((x) => x.login)).toEqual(['wild_card']);
  });

  it('a search combined with a filter keeps the OR inside parentheses', async () => {
    const a = await mkUser(db, { login: 'paren-a', bannedAt: NOW, banReason: 'x' });
    await mkUser(db, { login: 'paren-b' });
    const r = await listUsersPage(deps, userQuery({ q: String(a.id), filter: 'banned' }));
    expect(r.rows.every((x) => x.banned)).toBe(true);
    const r2 = await listUsersPage(deps, userQuery({ q: 'paren', filter: 'banned' }));
    expect(r2.rows.map((x) => x.login)).toEqual(['paren-a']);
  });
});
