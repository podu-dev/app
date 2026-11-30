import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import type { Db } from '@/db/client';
import { abuseReports, deskOutbox } from '@/db/schema';
import { runSync } from '@/lib/cron/sync';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { RecordingMailer } from '@/lib/mail/types';
import { createAbuseReport } from '@/lib/reports/service';
import type { Deps } from '@/lib/pods/service';
import { DESK_SECRET, DESK_URL, FakeDesk } from './fake-desk';

const NOW = new Date('2027-03-01T12:00:00.000Z');
let db: Db;
let desk: FakeDesk;
let deps: Deps;
beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(async () => {
  await db.delete(deskOutbox);
  await db.delete(abuseReports);
  desk = new FakeDesk({ status: 201 });
  deps = { db, dns: new FakeDnsProvider(), mailer: new RecordingMailer(), now: () => NOW, desk: { fetchImpl: desk.fetch, timeoutMs: 50 } };
  vi.stubEnv('PODU_DESK_INTAKE_URL', DESK_URL);
  vi.stubEnv('AUTH_URL', 'https://dash.podu.dev');
  vi.stubEnv('PODU_DESK_INTAKE_SECRET', '');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

let n = 0;
const queue = async (count: number) => {
  for (let i = 0; i < count; i++) await createAbuseReport(deps, { podName: `sync-pod${i}`, reason: 'spam', details: 'Spam all over the page.' }, `sk-${++n}`);
};

describe('runSync drains the desk outbox', () => {
  it('unconfigured: desk summary says so, nothing is called', async () => {
    await queue(2);
    const s = await runSync(deps);
    expect(s.desk).toEqual({ sent: 0, retried: 0, gaveUp: 0, pending: 2, notConfigured: true });
    expect(desk.calls).toHaveLength(0);
  });

  it('configured: due rows are delivered within the run, at most 25 per run', async () => {
    await queue(27);
    vi.stubEnv('PODU_DESK_INTAKE_SECRET', DESK_SECRET);
    const s = await runSync(deps);
    expect(s.ok).toBe(true);
    expect(s.desk).toEqual({ sent: 25, retried: 0, gaveUp: 0, pending: 2, notConfigured: false });
    expect((await runSync(deps)).desk).toMatchObject({ sent: 2, pending: 0 });
  });

  it('the DNS time budget does not starve the outbox (its own slice)', async () => {
    await queue(1);
    vi.stubEnv('PODU_DESK_INTAKE_SECRET', DESK_SECRET);
    const s = await runSync(deps, { elapsedMs: () => 1e9 });
    expect(s.desk).toMatchObject({ sent: 1 });
  });

  it('an outbox failure never fails the sync', async () => {
    vi.stubEnv('PODU_DESK_INTAKE_SECRET', DESK_SECRET);
    await db.execute(sql`alter table desk_outbox rename to desk_outbox_away`);
    try {
      const s = await runSync(deps);
      expect(s.ok).toBe(true);
      expect(s.desk).toBe('error');
    } finally {
      await db.execute(sql`alter table desk_outbox_away rename to desk_outbox`);
    }
  });
});
