import { describe, it, expect, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import { users, pods, nsRequests, abuseReports, nameRequests, dnsRecords, rateLimits } from '@/db/schema';
import type { Db } from '@/db/client';

let db: Db;
const alice = { id: 1, login: 'alice', ghCreatedAt: new Date('2020-01-01') };
const recs = { '@': { CNAME: 'a.vercel.app' } };
beforeEach(async () => { db = await createTestDb(); await db.insert(users).values(alice); });

const user = (id: number, extra: Partial<typeof users.$inferInsert> = {}) =>
  ({ id, login: `u${id}`, ghCreatedAt: new Date('2020-01-01'), ...extra });

describe('users: personal pod limit', () => {
  it('accepts 0 and 100 with a reason, and null', async () => {
    await db.insert(users).values(user(2, { podLimit: 0, podLimitReason: 'abuse' }));
    await db.insert(users).values(user(3, { podLimit: 100, podLimitReason: 'big project' }));
    const [u] = await db.select().from(users).where(eq(users.id, 1));
    expect(u.podLimit).toBeNull();
    expect(u.lastLoginAt).toBeNull();
  });
  it('refuses 101 and -1', async () => {
    await expect(db.insert(users).values(user(2, { podLimit: 101, podLimitReason: 'x' }))).rejects.toThrow();
    await expect(db.insert(users).values(user(3, { podLimit: -1, podLimitReason: 'x' }))).rejects.toThrow();
  });
  it('refuses a limit without a reason', async () => {
    await expect(db.insert(users).values(user(2, { podLimit: 7 }))).rejects.toThrow();
  });
  it('allows a reason with a null limit', async () => {
    await db.insert(users).values(user(2, { podLimit: null, podLimitReason: 'reset to default' }));
  });
  it('stores last_login_at', async () => {
    const at = new Date('2026-11-18T10:00:00Z');
    await db.update(users).set({ lastLoginAt: at }).where(eq(users.id, 1));
    const [u] = await db.select().from(users).where(eq(users.id, 1));
    expect(u.lastLoginAt).toEqual(at);
  });
});

describe('pods: new lifecycle columns', () => {
  it('default to null and round-trip', async () => {
    const at = new Date('2026-11-18T10:00:00Z');
    const [p] = await db.insert(pods).values({ name: 'ok-name', userId: 1, host: 'vercel', records: recs }).returning();
    expect(p.unresolvedSince).toBeNull();
    expect(p.inactiveWarnedAt).toBeNull();
    await db.update(pods).set({ unresolvedSince: at, inactiveWarnedAt: at }).where(eq(pods.id, p.id));
    const [q] = await db.select().from(pods).where(eq(pods.id, p.id));
    expect(q.unresolvedSince).toEqual(at);
    expect(q.inactiveWarnedAt).toEqual(at);
  });
});

describe('name_requests', () => {
  const req = (name: string, status?: 'open' | 'approved' | 'rejected', userId = 1) =>
    ({ name, userId, reason: 'my project name', host: 'vercel', records: recs, ...(status ? { status } : {}) });

  it('defaults to open and round-trips records', async () => {
    const [r] = await db.insert(nameRequests).values(req('admin')).returning();
    expect(r.status).toBe('open');
    expect(r.records).toEqual(recs);
    expect(r.decidedBy).toBeNull();
    expect(r.decisionNote).toBeNull();
    expect(r.createdAt).toBeInstanceOf(Date);
  });
  it('allows only one open request per name', async () => {
    await db.insert(users).values(user(2));
    await db.insert(nameRequests).values(req('admin'));
    await expect(db.insert(nameRequests).values(req('admin', 'open', 2))).rejects.toThrow();
    await db.insert(nameRequests).values(req('admin', 'rejected', 2));
    await db.insert(nameRequests).values(req('admin', 'approved', 2));
  });
  it('rejects an unknown status and a bad name', async () => {
    await expect(db.insert(nameRequests).values(req('admin', 'weird' as never))).rejects.toThrow();
    await expect(db.insert(nameRequests).values(req('-bad'))).rejects.toThrow();
  });
  it('requires an existing user and cascades on user delete', async () => {
    await expect(db.insert(nameRequests).values(req('admin', 'open', 99))).rejects.toThrow();
    await db.insert(nameRequests).values(req('admin'));
    await db.delete(users).where(eq(users.id, 1));
    expect(await db.select().from(nameRequests)).toEqual([]);
  });
});

describe('decision columns', () => {
  it('ns_requests has decision_note', async () => {
    const [p] = await db.insert(pods).values({ name: 'ok-name', userId: 1, host: 'vercel', records: recs }).returning();
    const [r] = await db.insert(nsRequests)
      .values({ podId: p.id, nameservers: ['ns1.example.com', 'ns2.example.com'], reason: 'why', decisionNote: 'fine' })
      .returning();
    expect(r.decisionNote).toBe('fine');
  });
  it('abuse_reports has decided_by and decision_note', async () => {
    const [r] = await db.insert(abuseReports)
      .values({ podName: 'x', reason: 'spam', details: 'd', decidedBy: '@admin', decisionNote: 'dup' })
      .returning();
    expect(r.decidedBy).toBe('@admin');
    expect(r.decisionNote).toBe('dup');
  });
});

describe('dns_records journal', () => {
  const row = { podId: 1, type: 'A', name: 'alice', value: '203.0.113.5' };
  it('has no foreign key on pod_id and sets written_at', async () => {
    const [r] = await db.insert(dnsRecords).values({ ...row, podId: 12345 }).returning();
    expect(r.writtenAt).toBeInstanceOf(Date);
  });
  it('refuses a duplicate (type, name, value), even for another pod', async () => {
    await db.insert(dnsRecords).values(row);
    await expect(db.insert(dnsRecords).values({ ...row, podId: 2 })).rejects.toThrow();
    await db.insert(dnsRecords).values({ ...row, value: '203.0.113.6' });
    await db.insert(dnsRecords).values({ ...row, type: 'TXT' });
  });
  it('refuses an unknown type', async () => {
    await expect(db.insert(dnsRecords).values({ ...row, type: 'AAAA' })).rejects.toThrow();
  });
});

describe('rate_limits', () => {
  it('uses (bucket, key, window_start) as primary key and defaults hits to 0', async () => {
    const w = new Date('2026-11-18T10:00:00Z');
    const [r] = await db.insert(rateLimits).values({ bucket: 'check', key: 'abc', windowStart: w }).returning();
    expect(r.hits).toBe(0);
    await expect(db.insert(rateLimits).values({ bucket: 'check', key: 'abc', windowStart: w })).rejects.toThrow();
    await db.insert(rateLimits).values({ bucket: 'check', key: 'abc', windowStart: new Date('2026-11-18T10:01:00Z') });
    await db.insert(rateLimits).values({ bucket: 'report', key: 'abc', windowStart: w });
  });
});
