import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { cronRuns } from '@/db/schema';
import { claimJob } from '@/lib/cron/tick';

vi.mock('@/auth', () => ({ auth: async () => null }));
vi.mock('@/lib/deps', () => ({ getDeps: () => null, dnsProvider: () => null, backupStore: () => null }));
import { createTestDb } from '../helpers/db';

let db: Db;

beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(async () => {
  await db.delete(cronRuns);
});

describe('claimJob: timestamp precision', () => {
  it('claims a job whose last good run has microseconds, using the value as read back', async () => {
    await db.execute(sql`insert into cron_runs (job, last_started_at, last_ok_at) values ('scan', '2027-03-01T09:00:00.123000Z', '2027-03-01T09:00:05.123456Z')`);
    const [run] = await db.select().from(cronRuns);
    expect(run.lastOkAt?.toISOString()).toBe('2027-03-01T09:00:05.123Z');
    expect(await claimJob(db, 'scan', new Date('2027-03-01T10:00:00Z'), run.lastOkAt)).toBe(true);
  });

  it('still refuses when another call finished the job after it was read', async () => {
    await db.execute(sql`insert into cron_runs (job, last_started_at, last_ok_at) values ('scan', '2027-03-01T09:00:00Z', '2027-03-01T09:00:05.123456Z')`);
    expect(await claimJob(db, 'scan', new Date('2027-03-01T10:00:00Z'), new Date('2027-03-01T08:00:00Z'))).toBe(false);
  });
});
