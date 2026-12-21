import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestDb } from '../helpers/db';
import { abuseReports, mxRequests, nameRequests, nsRequests, pods, users } from '@/db/schema';
import type { Db } from '@/db/client';

// counts.ts logs through errorFacts (src/lib/api/http.ts), which imports the Auth.js instance.
vi.mock('@/auth', () => ({ auth: async () => null }));
import { effectivePodLimit } from '@/lib/pods/service';
import { countsOrNull, dashCounts, userChromeCounts } from '@/lib/dash/counts';

let db: Db;
const t = new Date(Date.UTC(2026, 10, 1));
const recs = { '@': { A: ['203.0.113.7'] } };

// The default limit (no personal one), however the environment sets it.
const DEFAULT = effectivePodLimit({ podLimit: null });

beforeAll(async () => {
  db = await createTestDb();
  await db.insert(users).values([
    { id: 1, login: 'alice', ghCreatedAt: t },
    { id: 2, login: 'bob', ghCreatedAt: t },
    { id: 3, login: 'carol', ghCreatedAt: t, podLimit: 8, podLimitReason: 'Test personal limit' },
  ]);
  const [a1, a2, , b1] = await db
    .insert(pods)
    .values([
      { name: 'cc-a1', userId: 1, host: 'own', records: recs, status: 'active' },
      { name: 'cc-a2', userId: 1, host: 'own', records: recs, status: 'suspended' },
      { name: 'cc-a3', userId: 1, records: {}, status: 'reserved', reservedUntil: t },
      { name: 'cc-b1', userId: 2, host: 'own', records: recs, status: 'active' },
    ])
    .returning({ id: pods.id });
  await db.insert(nsRequests).values([
    { podId: a1.id, nameservers: ['ns1.example.com', 'ns2.example.com'], reason: 'r', status: 'open' },
    { podId: a2.id, nameservers: ['ns1.example.com', 'ns2.example.com'], reason: 'r', status: 'rejected' },
    { podId: b1.id, nameservers: ['ns1.example.com', 'ns2.example.com'], reason: 'r', status: 'open' },
  ]);
  await db.insert(mxRequests).values([
    { podId: a1.id, mailServers: [{ priority: 10, host: 'mx.example.com' }], provider: 'Zoho', reason: 'r', status: 'open' },
    { podId: a2.id, mailServers: [{ priority: 10, host: 'mx.example.com' }], provider: 'Zoho', reason: 'r', status: 'approved' },
  ]);
  await db.insert(nameRequests).values([
    { name: 'ab', userId: 1, reason: 'r', status: 'open' },
    { name: 'cd', userId: 1, reason: 'r', status: 'rejected' },
    { name: 'ef', userId: 3, reason: 'r', status: 'open' },
  ]);
  await db.insert(abuseReports).values([
    { podName: 'cc-b1', reason: 'spam', details: 'd', status: 'open' },
    { podName: 'cc-b1', reason: 'spam', details: 'd', status: 'open' },
    { podName: 'cc-a1', reason: 'spam', details: 'd', status: 'dismissed' },
  ]);
});

describe('userChromeCounts', () => {
  it('counts every pod of the user and only their open NS, MX and name requests', async () => {
    expect(await userChromeCounts(db, 1)).toEqual({ pods: 3, openRequests: 3, limit: DEFAULT });
    expect(await userChromeCounts(db, 2)).toEqual({ pods: 1, openRequests: 1, limit: DEFAULT });
    expect(await userChromeCounts(db, 3)).toEqual({ pods: 0, openRequests: 1, limit: 8 }); // a personal limit
  });

  it('zero for a user with nothing (or no row)', async () => {
    expect(await userChromeCounts(db, 999)).toEqual({ pods: 0, openRequests: 0, limit: DEFAULT });
  });
});

describe('dashCounts (one round trip for the sidebar)', () => {
  it('an admin: their own numbers plus open abuse reports and the open queue across all users', async () => {
    expect(await dashCounts(db, 1, true)).toEqual({ pods: 3, openRequests: 3, limit: DEFAULT, admin: { openReports: 2, openQueue: 5 } });
  });

  it('anyone else: their own numbers and admin null; the admin tables are never queried', async () => {
    const sqls: string[] = [];
    const real = db.execute.bind(db);
    const watch = vi.spyOn(db, 'execute').mockImplementation(((q: Parameters<typeof db.execute>[0]) => {
      sqls.push(JSON.stringify(q));
      return real(q);
    }) as typeof db.execute);
    expect(await dashCounts(db, 2, false)).toEqual({ pods: 1, openRequests: 1, limit: DEFAULT, admin: null });
    watch.mockRestore();
    expect(sqls).toHaveLength(1);
    expect(sqls[0]).not.toContain('abuse_reports');
  });
});

describe('countsOrNull', () => {
  it('passes the counts through', async () => {
    expect(await countsOrNull('Test', async () => ({ pods: 1, openRequests: 0 }))).toEqual({ pods: 1, openRequests: 0 });
  });

  it('a failure gives null and one log line with the class and code, never the message', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const e = Object.assign(new Error('password=hunter2 in a message'), { code: '57P01' });
    expect(await countsOrNull('Test', async () => Promise.reject(e))).toBeNull();
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(log.mock.calls)).not.toContain('hunter2');
    expect(log.mock.calls[0]).toEqual(['Test counts failed', 'Error', { code: '57P01' }]);
    log.mockRestore();
  });
});
