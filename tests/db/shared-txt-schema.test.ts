import { describe, it, expect, beforeEach } from 'vitest';
import { eq, sql } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import { pods, sharedTxt, sharedTxtSync, users } from '@/db/schema';
import type { Db } from '@/db/client';

let db: Db;
let podId: number;
const exp = new Date('2027-03-15T00:00:00Z');
beforeEach(async () => {
  db = await createTestDb();
  await db.insert(users).values({ id: 1, login: 'alice', ghCreatedAt: new Date('2020-01-01') });
  [{ id: podId }] = await db.insert(pods).values({ name: 'alice', userId: 1, host: 'vercel', records: { '@': { CNAME: 'a.vercel.app' } } }).returning({ id: pods.id });
});

describe('shared_txt (migration 0006)', () => {
  it('applies on PGlite and round-trips a row with a default created_at', async () => {
    const [r] = await db.insert(sharedTxt).values({ podId, label: '_vercel', value: 'vc-domain-verify=alice.podu.dev,abc', expiresAt: exp }).returning();
    expect(r).toMatchObject({ podId, label: '_vercel', value: 'vc-domain-verify=alice.podu.dev,abc', expiresAt: exp });
    expect(r.createdAt).toBeInstanceOf(Date);
  });

  it('a value is unique per label', async () => {
    await db.insert(sharedTxt).values({ podId, label: '_vercel', value: 'v', expiresAt: exp });
    await expect(db.insert(sharedTxt).values({ podId, label: '_vercel', value: 'v', expiresAt: exp })).rejects.toThrow();
    await db.insert(sharedTxt).values({ podId, label: '_other', value: 'v', expiresAt: exp });
  });

  it('needs an existing pod and goes with it (cascade)', async () => {
    await expect(db.insert(sharedTxt).values({ podId: podId + 99, label: '_vercel', value: 'x', expiresAt: exp })).rejects.toThrow();
    await db.insert(sharedTxt).values({ podId, label: '_vercel', value: 'v', expiresAt: exp });
    await db.delete(pods).where(eq(pods.id, podId));
    expect(await db.select().from(sharedTxt)).toEqual([]);
  });

  it('has the label and pod indexes; expires_at is required', async () => {
    const idx = await db.execute(sql`select indexname from pg_indexes where tablename = 'shared_txt' order by indexname`);
    const names = (idx as unknown as { rows: { indexname: string }[] }).rows.map((r) => r.indexname);
    expect(names).toEqual(['shared_txt_label_idx', 'shared_txt_label_value_uq', 'shared_txt_pkey', 'shared_txt_pod_idx']);
    await expect(db.execute(sql`insert into shared_txt (pod_id, label, value) values (${podId}, '_vercel', 'y')`)).rejects.toThrow();
  });

  it('shared_txt_sync: one row per label, versions default to 0, lease and alert empty', async () => {
    const [r] = await db.insert(sharedTxtSync).values({ label: '_vercel' }).returning();
    expect(r).toEqual({ label: '_vercel', version: 0, appliedVersion: 0, leaseUntil: null, leaseOwner: null, alertedAt: null });
    await expect(db.insert(sharedTxtSync).values({ label: '_vercel' })).rejects.toThrow();
  });
});
