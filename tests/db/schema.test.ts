import { describe, it, expect, beforeEach } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import { users, pods, nsRequests, nameRequests, reservedNames, abuseReports, auditLog } from '@/db/schema';
import type { Db } from '@/db/client';

let db: Db;
const alice = { id: 1, login: 'alice', ghCreatedAt: new Date('2020-01-01') };
const recs = { '@': { CNAME: 'a.vercel.app' } };
beforeEach(async () => { db = await createTestDb(); await db.insert(users).values(alice); });

describe('pods table', () => {
  it('enforces unique name', async () => {
    const row = { name: 'alice', userId: 1, host: 'vercel', records: recs };
    await db.insert(pods).values(row);
    await expect(db.insert(pods).values(row)).rejects.toThrow();
  });
  it('rejects bad name via check constraint', async () => {
    await expect(db.insert(pods).values({ name: '-bad', userId: 1, host: 'vercel', records: recs })).rejects.toThrow();
  });
  it('rejects unknown status', async () => {
    await expect(db.insert(pods).values({ name: 'ok-name', userId: 1, host: 'vercel', status: 'weird', records: recs } as never)).rejects.toThrow();
  });
  it('accepts the deleting status', async () => {
    const [p] = await db.insert(pods).values({ name: 'del-name', userId: 1, host: 'vercel', status: 'deleting', records: recs }).returning();
    expect(p.status).toBe('deleting');
  });
  it('defaults status to pending and round-trips records', async () => {
    const [p] = await db.insert(pods).values({ name: 'ok-name', userId: 1, host: 'vercel', records: recs }).returning();
    expect(p.status).toBe('pending');
    expect(p.records).toEqual(recs);
    expect(p.createdAt).toBeInstanceOf(Date);
  });
  it('requires an existing user', async () => {
    await expect(db.insert(pods).values({ name: 'ok-name', userId: 99, host: 'vercel', records: recs })).rejects.toThrow();
  });
});

describe('pods: reserved lifecycle (migration 0008)', () => {
  const until = new Date('2026-12-06T12:00:00Z');
  it('applies on PGlite: the lifecycle columns exist and the partial index is there', async () => {
    const cols = await db.execute(sql`select column_name, is_nullable, data_type from information_schema.columns where table_name = 'pods' and column_name in ('host','reserved_until','reminder7_at','reminder1_at','pointed_at') order by column_name`);
    const rows = (cols as unknown as { rows: { column_name: string; is_nullable: string; data_type: string }[] }).rows;
    expect(rows.map((r) => [r.column_name, r.is_nullable, r.data_type])).toEqual([
      ['host', 'YES', 'text'],
      ['pointed_at', 'YES', 'timestamp with time zone'],
      ['reminder1_at', 'YES', 'timestamp with time zone'],
      ['reminder7_at', 'YES', 'timestamp with time zone'],
      ['reserved_until', 'YES', 'timestamp with time zone'],
    ]);
    const idx = await db.execute(sql`select indexdef from pg_indexes where indexname = 'pods_reserved_until_idx'`);
    expect((idx as unknown as { rows: { indexdef: string }[] }).rows[0].indexdef).toMatch(/WHERE \(status = 'reserved'::text\)/);
  });
  it('accepts a reserved pod with no host, no records and a clock', async () => {
    const [p] = await db.insert(pods).values({ name: 'res-name', userId: 1, host: null, records: {}, status: 'reserved', reservedUntil: until }).returning();
    expect(p).toMatchObject({ status: 'reserved', host: null, reservedUntil: until, pointedAt: null, reminder7At: null, reminder1At: null });
  });
  it('a reserved pod needs reserved_until', async () => {
    await expect(db.insert(pods).values({ name: 'res-name', userId: 1, host: null, records: {}, status: 'reserved' })).rejects.toThrow();
  });
  it('only a reserved, suspended or deleting pod may have no host', async () => {
    await expect(db.insert(pods).values({ name: 'res-a', userId: 1, host: null, records: {}, status: 'active' })).rejects.toThrow();
    await expect(db.insert(pods).values({ name: 'res-b', userId: 1, host: null, records: {}, status: 'pending' })).rejects.toThrow();
    await db.insert(pods).values({ name: 'res-c', userId: 1, host: null, records: {}, status: 'suspended', reservedUntil: until });
    await db.insert(pods).values({ name: 'res-d', userId: 1, host: null, records: {}, status: 'deleting', reservedUntil: until });
  });
});

describe('name_requests: name and reason only (migration 0008)', () => {
  it('accepts a request without host and records', async () => {
    const [r] = await db.insert(nameRequests).values({ name: 'ab', userId: 1, reason: 'My project' }).returning();
    expect(r).toMatchObject({ host: null, records: null, status: 'open' });
  });
});

describe('ns_requests', () => {
  async function mkPod() {
    const [p] = await db.insert(pods).values({ name: 'ok-name', userId: 1, host: 'vercel', records: recs }).returning();
    return p;
  }
  const req = (podId: number, status?: 'open' | 'approved' | 'rejected') =>
    ({ podId, nameservers: ['ns1.example.com', 'ns2.example.com'], reason: 'why', ...(status ? { status } : {}) });

  it('allows only one open request per pod', async () => {
    const p = await mkPod();
    await db.insert(nsRequests).values(req(p.id));
    await expect(db.insert(nsRequests).values(req(p.id))).rejects.toThrow();
    await db.insert(nsRequests).values(req(p.id, 'rejected'));
    await db.insert(nsRequests).values(req(p.id, 'approved'));
  });
  it('rejects unknown status', async () => {
    const p = await mkPod();
    await expect(db.insert(nsRequests).values(req(p.id, 'weird' as never))).rejects.toThrow();
  });
  it('cascades on pod delete', async () => {
    const p = await mkPod();
    await db.insert(nsRequests).values(req(p.id));
    await db.delete(pods).where(eq(pods.id, p.id));
    expect(await db.select().from(nsRequests)).toHaveLength(0);
  });
});

describe('other tables', () => {
  it('reserved_names is keyed by name', async () => {
    await db.insert(reservedNames).values({ name: 'schema-test-name', reason: 'infra' });
    await expect(db.insert(reservedNames).values({ name: 'schema-test-name', reason: 'x' })).rejects.toThrow();
  });
  it('abuse_reports defaults to open and checks status', async () => {
    const [r] = await db.insert(abuseReports).values({ podName: 'x', reason: 'spam', details: 'd' }).returning();
    expect(r.status).toBe('open');
    await expect(db.insert(abuseReports).values({ podName: 'x', reason: 'spam', details: 'd', status: 'bad' as never })).rejects.toThrow();
  });
  it('audit_log stores json before/after', async () => {
    const [a] = await db.insert(auditLog).values({ actor: 'system', action: 'sync', podName: 'x', after: { a: 1 } }).returning();
    expect(a.after).toEqual({ a: 1 });
    expect(a.before).toBeNull();
  });
  it('users default is_admin false', async () => {
    const [u] = await db.select().from(users).where(eq(users.id, 1));
    expect(u.isAdmin).toBe(false);
  });
});

describe('indexes', () => {
  it('has the expected indexes', async () => {
    const res = await db.execute(sql`select indexname from pg_indexes where schemaname = 'public'`);
    const names = (res as unknown as { rows: { indexname: string }[] }).rows.map((r) => r.indexname);
    for (const n of ['pods_user_idx', 'pods_status_idx', 'audit_pod_idx', 'ns_requests_one_open']) expect(names).toContain(n);
  });
});
