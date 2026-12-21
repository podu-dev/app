import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@/db/client';
import { cronRuns } from '@/db/schema';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { RecordingMailer } from '@/lib/mail/types';
import { createTestDb } from '../helpers/db';
import { FakeBackupStore } from '../helpers/backup-store';
import { mkUser } from './helpers';

const h = vi.hoisted(() => ({ deps: null as unknown, dns: null as unknown, store: null as unknown }));
vi.mock('@/auth', () => ({ auth: async () => null }));
vi.mock('@/lib/deps', () => ({ getDeps: () => h.deps, dnsProvider: () => h.dns, backupStore: () => h.store }));

import * as route from '@/app/api/cron/tick/route';
import {
  claimJob,
  HEADROOM_MS,
  isDue,
  JOB_BUDGET_MS,
  MIN_START_MS,
  runTick,
  TICK_BUDGET_MS,
  TICK_JOBS,
  type JobContext,
  type JobRunner,
  type TickJob,
} from '@/lib/cron/tick';

const SECRET = 'tick-test-cron-secret';
const PERSONAL = /@|example|user\d|alice|podu\.dev/;
const netGuard = vi.fn(async () => {
  throw new Error('network call in a tick test');
});

let db: Db;
let now: Date;
let elapsed: number;
let calls: TickJob[];
let contexts: Partial<Record<TickJob, JobContext>>;

const at = (iso: string) => {
  now = new Date(iso);
};
const day = (d: Date) => d.toISOString().slice(0, 10);

/** Fake runners: each records its call and answers ok (backup: today's copy complete). */
function fakes(over: Partial<Record<TickJob, JobRunner>> = {}): Partial<Record<TickJob, JobRunner>> {
  const out: Partial<Record<TickJob, JobRunner>> = {};
  for (const job of TICK_JOBS) {
    out[job] = async (ctx) => {
      calls.push(job);
      contexts[job] = ctx;
      if (over[job]) return over[job](ctx);
      return job === 'backup' ? { ok: true, status: 'complete', day: day(ctx.now) } : { ok: true, job };
    };
  }
  return out;
}

const tick = (runners = fakes(), url?: URL) => runTick(h.deps as never, { runners, elapsedMs: () => elapsed, url });
const statuses = (body: { jobs: Record<string, { status: string }> }) => Object.fromEntries(Object.entries(body.jobs).map(([k, v]) => [k, v.status]));
const row = async (job: string) => (await db.select().from(cronRuns)).find((r) => r.job === job);
const seed = (job: string, values: Partial<typeof cronRuns.$inferInsert>) => db.insert(cronRuns).values({ job, ...values });
const completeOn = (s: FakeBackupStore, d: string) =>
  s.snapshots.set(d, { day: d, status: 'complete', schema_version: 1, started_at: '', finished_at: '', counts: '{}', sha256: 'x', lease_owner: null, lease_until: null });

beforeAll(async () => {
  db = await createTestDb();
  await mkUser(db, { login: 'alice' });
});
beforeEach(async () => {
  await db.delete(cronRuns);
  process.env.CRON_SECRET = SECRET;
  at('2027-03-01T12:00:00Z');
  elapsed = 0;
  calls = [];
  contexts = {};
  const dns = new FakeDnsProvider();
  h.dns = dns;
  h.store = null;
  h.deps = { db, dns, mailer: new RecordingMailer(), now: () => now };
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubGlobal('fetch', netGuard);
});
afterEach(() => {
  delete process.env.CRON_SECRET;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  expect(netGuard).not.toHaveBeenCalled();
});

describe('tick: due rules', () => {
  it('sync runs on every call', async () => {
    for (const t of ['10:00', '10:05', '10:10']) {
      at(`2027-03-01T${t}:00Z`);
      const r = await tick();
      expect(r.body.jobs.sync.status).toBe('ran');
    }
    expect(calls.filter((j) => j === 'sync')).toHaveLength(3);
  });

  it('scan: due when never run, not at 29 minutes, due at 30 minutes', async () => {
    at('2027-03-01T10:00:00Z');
    expect((await tick()).body.jobs.scan.status).toBe('ran');
    at('2027-03-01T10:29:00Z');
    expect((await tick()).body.jobs.scan.status).toBe('skipped-not-due');
    at('2027-03-01T10:30:00Z');
    expect((await tick()).body.jobs.scan.status).toBe('ran');
    expect(calls.filter((j) => j === 'scan')).toHaveLength(2);
  });

  it('inactive after 03:00 UTC and release after 04:00 UTC, once per day', async () => {
    await seed('inactive', { lastOkAt: new Date('2027-02-28T03:00:05Z') });
    await seed('release', { lastOkAt: new Date('2027-02-28T04:00:05Z') });
    const seen: Record<string, [string, string]> = {};
    for (const t of ['02:55', '03:00', '03:05', '03:55', '04:00', '04:05', '23:55']) {
      at(`2027-03-01T${t}:00Z`);
      const { jobs } = (await tick()).body;
      seen[t] = [jobs.inactive.status, jobs.release.status];
    }
    expect(seen).toEqual({
      '02:55': ['skipped-not-due', 'skipped-not-due'],
      '03:00': ['ran', 'skipped-not-due'],
      '03:05': ['skipped-not-due', 'skipped-not-due'],
      '03:55': ['skipped-not-due', 'skipped-not-due'],
      '04:00': ['skipped-not-due', 'ran'],
      '04:05': ['skipped-not-due', 'skipped-not-due'],
      '23:55': ['skipped-not-due', 'skipped-not-due'],
    });
    at('2027-03-02T03:00:00Z');
    expect((await tick()).body.jobs.inactive.status).toBe('ran');
  });

  it('a missed day is caught up on the next call, then not again until the next boundary', async () => {
    await seed('inactive', { lastOkAt: new Date('2027-02-27T03:00:00Z') });
    await seed('release', { lastOkAt: new Date('2027-02-27T04:00:00Z') });
    at('2027-03-01T01:00:00Z');
    let jobs = (await tick()).body.jobs;
    expect([jobs.inactive.status, jobs.release.status]).toEqual(['ran', 'ran']);
    at('2027-03-01T01:05:00Z');
    jobs = (await tick()).body.jobs;
    expect([jobs.inactive.status, jobs.release.status]).toEqual(['skipped-not-due', 'skipped-not-due']);
    at('2027-03-01T03:00:00Z');
    expect((await tick()).body.jobs.inactive.status).toBe('ran');
  });

  it('a job that failed is retried on the next call (its last good run is still old)', async () => {
    at('2027-03-01T03:00:00Z');
    let first = true;
    const runners = () =>
      fakes({
        inactive: async () => {
          if (first) {
            first = false;
            throw new Error('boom');
          }
          return { ok: true };
        },
      });
    expect((await tick(runners())).body.jobs.inactive.status).toBe('error');
    at('2027-03-01T03:05:00Z');
    expect((await tick(runners())).body.jobs.inactive.status).toBe('ran');
  });

  it('isDue edges', () => {
    const ok = (iso: string) => ({ lastOkAt: new Date(iso), lastSummary: null });
    expect(isDue('scan', ok('2027-03-01T10:00:00Z'), new Date('2027-03-01T10:29:59.999Z'))).toBe(false);
    expect(isDue('scan', ok('2027-03-01T10:00:00Z'), new Date('2027-03-01T10:30:00Z'))).toBe(true);
    expect(isDue('release', ok('2027-03-01T03:59:59Z'), new Date('2027-03-01T03:59:59.999Z'))).toBe(false);
    expect(isDue('release', ok('2027-03-01T03:59:59Z'), new Date('2027-03-01T04:00:00Z'))).toBe(true);
    expect(isDue('inactive', undefined, new Date('2027-03-01T00:00:00Z'))).toBe(true);
    expect(isDue('backup', undefined, new Date('2027-03-01T01:59:59Z'))).toBe(false);
    expect(isDue('backup', undefined, new Date('2027-03-01T02:00:00Z'))).toBe(true);
    const done = { lastOkAt: new Date('2027-03-01T02:10:00Z'), lastSummary: { ok: true, status: 'exists', day: '2027-03-01' } };
    expect(isDue('backup', done, new Date('2027-03-01T02:59:59Z'))).toBe(true);
    expect(isDue('backup', done, new Date('2027-03-01T03:00:00Z'))).toBe(false);
    // Yesterday's copy reported today (just after midnight) does not count as today's.
    const late = { lastOkAt: new Date('2027-03-01T00:20:00Z'), lastSummary: { ok: true, status: 'complete', day: '2027-02-28' } };
    expect(isDue('backup', late, new Date('2027-03-01T05:00:00Z'))).toBe(true);
    expect(isDue('sync', ok('2027-03-01T10:00:00Z'), new Date('2027-03-01T10:00:00Z'))).toBe(true);
  });

  it('backup stays due after its window while the OneDrive step ran short of time; not once its outcome is final', () => {
    const run = (onedrive: string) => ({ lastOkAt: new Date('2027-03-01T02:59:00Z'), lastSummary: { ok: true, status: 'exists', day: '2027-03-01', onedrive } });
    expect(isDue('backup', run('skipped-budget'), new Date('2027-03-01T03:05:00Z'))).toBe(true);
    expect(isDue('backup', run('skipped-budget'), new Date('2027-03-01T23:55:00Z'))).toBe(true);
    for (const final of ['uploaded', 'not-allowed', 'not-connected', 'error']) expect(isDue('backup', run(final), new Date('2027-03-01T03:05:00Z')), final).toBe(false);
    // Yesterday's skipped OneDrive step does not keep today's backup due before its window.
    const old = { lastOkAt: new Date('2027-02-28T23:00:00Z'), lastSummary: { ok: true, status: 'exists', day: '2027-02-28', onedrive: 'skipped-budget' } };
    expect(isDue('backup', old, new Date('2027-03-01T01:00:00Z'))).toBe(false);
  });
});

describe('tick: backup', () => {
  beforeEach(() => {
    h.store = new FakeBackupStore();
  });
  const real = () => {
    const f = fakes();
    delete f.backup;
    return f;
  };

  it('only in its window, then exists; outside the window once done: not due', async () => {
    const store = h.store as FakeBackupStore;
    at('2027-03-01T01:55:00Z');
    expect((await tick(real())).body.jobs.backup.status).toBe('skipped-not-due');
    at('2027-03-01T02:00:00Z');
    let r = await tick(real());
    expect(r.status).toBe(200);
    expect(r.body.jobs.backup).toMatchObject({ status: 'ran', summary: { status: 'complete', day: '2027-03-01' } });
    at('2027-03-01T02:05:00Z');
    expect((await tick(real())).body.jobs.backup).toMatchObject({ status: 'ran', summary: { status: 'exists', day: '2027-03-01' } });
    const writes = store.log.length;
    at('2027-03-01T03:00:00Z');
    r = await tick(real());
    expect(r.body.jobs.backup.status).toBe('skipped-not-due');
    at('2027-03-02T01:00:00Z');
    expect((await tick(real())).body.jobs.backup.status).toBe('skipped-not-due');
    expect(store.log.length).toBe(writes);
    expect((await row('backup'))?.lastSummary).toMatchObject({ status: 'exists', day: '2027-03-01' });
  });

  it('partial (202) → the next tick finishes → exists', async () => {
    const store = h.store as FakeBackupStore;
    completeOn(store, '2027-02-28');
    let stall = true;
    // Time runs out before the first chunk write of the first run.
    store.beforeBatch = (n) => {
      if (stall && n === 1) elapsed = 10 * TICK_BUDGET_MS;
    };
    at('2027-03-01T02:00:00Z');
    let r = await tick(real());
    expect(r.status).toBe(200);
    expect(r.body.jobs.backup).toMatchObject({ status: 'ran', summary: { status: 'partial', day: '2027-03-01', stale: false } });
    // Out of tick budget: the rest waits for the next tick and records nothing.
    expect(statuses(r.body)).toMatchObject({ inactive: 'skipped-budget', release: 'skipped-budget', scan: 'skipped-budget' });
    expect(await row('inactive')).toBeUndefined();
    stall = false;
    elapsed = 0;
    at('2027-03-01T02:05:00Z');
    r = await tick(real());
    expect(r.body.jobs.backup).toMatchObject({ status: 'ran', summary: { status: 'complete', day: '2027-03-01' } });
    expect(statuses(r.body)).toMatchObject({ inactive: 'ran', release: 'ran', scan: 'ran' });
    at('2027-03-01T02:10:00Z');
    expect((await tick(real())).body.jobs.backup).toMatchObject({ status: 'ran', summary: { status: 'exists' } });
  });

  it('a missed window is caught up on the next call after it; a partial left at 02:55 finishes at 03:00', async () => {
    at('2027-03-01T05:00:00Z');
    expect((await tick(real())).body.jobs.backup).toMatchObject({ status: 'ran', summary: { status: 'complete', day: '2027-03-01' } });

    await db.delete(cronRuns);
    const store = new FakeBackupStore();
    h.store = store;
    completeOn(store, '2027-02-28');
    let stall = true;
    store.beforeBatch = (n) => {
      if (stall && n === 1) elapsed = 10 * TICK_BUDGET_MS;
    };
    at('2027-03-01T02:55:00Z');
    expect((await tick(real())).body.jobs.backup).toMatchObject({ summary: { status: 'partial' } });
    stall = false;
    elapsed = 0;
    at('2027-03-01T03:00:00Z');
    expect((await tick(real())).body.jobs.backup).toMatchObject({ status: 'ran', summary: { status: 'complete' } });
    at('2027-03-01T03:05:00Z');
    expect((await tick(real())).body.jobs.backup.status).toBe('skipped-not-due');
  });

  it('a stale backup (partial, no recent complete copy) makes the tick answer 500; the others still run', async () => {
    const store = h.store as FakeBackupStore;
    store.beforeBatch = (n) => {
      if (n === 1) elapsed = 10 * TICK_BUDGET_MS;
    };
    at('2027-03-01T02:00:00Z');
    const r = await tick(real());
    expect(r.status).toBe(500);
    expect(r.body.ok).toBe(false);
    expect(r.body.jobs.backup).toEqual({ status: 'error', error: 'backup stale' });
    expect(r.body.jobs.sync.status).toBe('ran');
    expect(await row('backup')).toMatchObject({ lastError: 'http_500', lastSummary: { ok: false, error: 'backup stale' } });
  });

  it('not configured in its window: error with the short code, recorded as http_503', async () => {
    h.store = null;
    at('2027-03-01T02:00:00Z');
    const r = await tick(real());
    expect(r.status).toBe(500);
    expect(r.body.jobs.backup).toEqual({ status: 'error', error: 'backup not configured' });
    expect((await row('backup'))?.lastError).toBe('http_503');
  });
});

describe('tick: budget, errors, overlap', () => {
  it('each job gets min(its default, time left − headroom) with its own elapsed clock', async () => {
    at('2027-03-01T04:30:00Z');
    const r = await tick(
      fakes({
        sync: async () => {
          elapsed += 20_000;
          return { ok: true };
        },
      }),
    );
    expect(r.status).toBe(200);
    expect(contexts.sync?.budget.budgetMs).toBe(Math.min(JOB_BUDGET_MS.sync, TICK_BUDGET_MS - HEADROOM_MS));
    expect(contexts.backup?.budget.budgetMs).toBe(Math.min(JOB_BUDGET_MS.backup, TICK_BUDGET_MS - 20_000 - HEADROOM_MS));
    expect(contexts.scan?.budget.budgetMs).toBe(TICK_BUDGET_MS - 20_000 - HEADROOM_MS);
    expect(contexts.scan?.budget.elapsedMs()).toBe(0);
    elapsed += 1234;
    expect(contexts.scan?.budget.elapsedMs()).toBe(1234);
  });

  it('budget exhaustion skips (nothing recorded) and the next tick runs them', async () => {
    at('2027-03-01T04:30:00Z');
    const slowSync = fakes({
      sync: async () => {
        elapsed += TICK_BUDGET_MS - MIN_START_MS + 1;
        return { ok: true };
      },
    });
    let r = await tick(slowSync);
    expect(r.status).toBe(200);
    expect(statuses(r.body)).toEqual({ sync: 'ran', backup: 'skipped-budget', inactive: 'skipped-budget', release: 'skipped-budget', scan: 'skipped-budget' });
    expect((await db.select().from(cronRuns)).map((x) => x.job)).toEqual(['sync']);
    elapsed = 0;
    at('2027-03-01T04:35:00Z');
    r = await tick();
    expect(statuses(r.body)).toEqual({ sync: 'ran', backup: 'ran', inactive: 'ran', release: 'ran', scan: 'ran' });
  });

  it('a thrown sub-job does not stop the rest; 500 with the error class only', async () => {
    at('2027-03-01T04:30:00Z');
    const r = await tick(
      fakes({
        inactive: async () => {
          throw new TypeError('alice@example.com secret detail');
        },
      }),
    );
    expect(r.status).toBe(500);
    expect(r.body.ok).toBe(false);
    expect(r.body.jobs.inactive).toEqual({ status: 'error', error: 'TypeError' });
    expect(statuses(r.body)).toEqual({ sync: 'ran', backup: 'ran', inactive: 'error', release: 'ran', scan: 'ran' });
    expect(JSON.stringify(r.body)).not.toMatch(PERSONAL);
    expect((await row('inactive'))?.lastError).toBe('TypeError');
  });

  it('an error answer from a job (status ≥ 400) is recorded as http_<status>', async () => {
    at('2027-03-01T10:00:00Z');
    const r = await tick(fakes({ scan: async () => ({ status: 502, body: { ok: false } }) }));
    expect(r.status).toBe(500);
    expect(r.body.jobs.scan).toEqual({ status: 'error', error: 'http_502' });
    expect((await row('scan'))?.lastError).toBe('http_502');
  });

  it('a failed claim query: that job is an error, the others still try', async () => {
    at('2027-03-01T10:00:00Z');
    const failing = new Proxy(db, {
      get(target, prop, recv) {
        if (prop === 'insert') return () => {
          throw new RangeError('db down');
        };
        return Reflect.get(target, prop, recv);
      },
    });
    h.deps = { ...(h.deps as object), db: failing };
    const r = await tick();
    expect(r.status).toBe(500);
    for (const job of TICK_JOBS) {
      const j = r.body.jobs[job];
      expect(j.status === 'skipped-not-due' || (j.status === 'error' && j.error === 'RangeError'), job).toBe(true);
    }
    expect(r.body.jobs.sync).toEqual({ status: 'error', error: 'RangeError' });
    expect(calls).toEqual([]);
  });

  it('a second tick while the first is running a job skips that job (busy); no job runs twice', async () => {
    at('2027-03-01T04:30:00Z');
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let started!: () => void;
    const inSync = new Promise<void>((r) => (started = r));
    const first = tick(
      fakes({
        sync: async () => {
          started();
          await gate;
          return { ok: true };
        },
      }),
    );
    await inSync;
    const second = await tick();
    expect(second.body.jobs.sync.status).toBe('skipped-busy');
    release();
    const a = await first;
    for (const job of TICK_JOBS) expect(calls.filter((j) => j === job), job).toHaveLength(1);
    expect(a.body.jobs.sync.status).toBe('ran');
    expect(second.status).toBe(200);
  });

  it('two ticks started together never run a sub-job twice', async () => {
    at('2027-03-01T04:30:00Z');
    const slow: JobRunner = async () => {
      await new Promise((r) => setTimeout(r, 20));
      return { ok: true };
    };
    const runners = () => fakes({ sync: slow, scan: slow, inactive: slow, release: slow });
    const [a, b] = await Promise.all([tick(runners()), tick(runners())]);
    for (const job of TICK_JOBS) expect(calls.filter((j) => j === job), job).toHaveLength(1);
    for (const job of TICK_JOBS) expect([a.body.jobs[job].status, b.body.jobs[job].status].sort()).toContain('ran');
  });

  it('a claim left by a crashed run frees itself after 90 seconds', async () => {
    at('2027-03-01T10:00:00Z');
    await seed('sync', { lastStartedAt: new Date('2027-03-01T09:58:40Z') });
    expect((await tick()).body.jobs.sync.status).toBe('skipped-busy');
    at('2027-03-01T10:00:11Z');
    expect((await tick()).body.jobs.sync.status).toBe('ran');
  });
});

describe('claimJob', () => {
  const T = new Date('2027-03-01T10:00:00Z');
  const okAt = new Date('2027-03-01T09:55:00Z');

  it('claims a new job and a finished one; refuses one finished by another call since it was read', async () => {
    expect(await claimJob(db, 'scan', T, null)).toBe(true);
    await seed('release', { lastStartedAt: new Date('2027-03-01T09:54:00Z'), lastOkAt: okAt });
    // Read before that run finished (no good run seen): another call has done it since.
    expect(await claimJob(db, 'release', T, null)).toBe(false);
    expect(await claimJob(db, 'release', T, new Date(okAt.getTime() - 1))).toBe(false);
    expect((await row('release'))?.lastStartedAt?.toISOString()).toBe('2027-03-01T09:54:00.000Z');
    expect(await claimJob(db, 'release', T, okAt)).toBe(true);
    expect((await row('release'))?.lastStartedAt?.toISOString()).toBe(T.toISOString());
    // Now held: a second claim fails until the run ends or the hold runs out.
    expect(await claimJob(db, 'release', new Date(T.getTime() + 1000), okAt)).toBe(false);
    expect(await claimJob(db, 'release', new Date(T.getTime() + 90_001), okAt)).toBe(true);
  });

  it('a run that ended in an error frees the claim', async () => {
    await seed('scan', { lastStartedAt: new Date('2027-03-01T09:59:50Z'), lastErrorAt: new Date('2027-03-01T09:59:55Z'), lastError: 'TypeError' });
    expect(await claimJob(db, 'scan', T, null)).toBe(true);
  });
});

describe('tick: real jobs and bookkeeping', () => {
  it('each sub-job records its own run under its own name; no tick row', async () => {
    h.store = new FakeBackupStore();
    at('2027-03-01T04:30:00Z');
    const r = await runTick(h.deps as never, { elapsedMs: () => elapsed });
    expect(r.status).toBe(200);
    expect(statuses(r.body)).toEqual({ sync: 'ran', backup: 'ran', inactive: 'ran', release: 'ran', scan: 'ran' });
    expect(JSON.stringify(r.body)).not.toMatch(PERSONAL);
    const all = await db.select().from(cronRuns);
    // The backup's OneDrive step keeps its own row (mail is not set up here: its final word for today).
    expect(all.find((x) => x.job === 'backup_onedrive')?.lastSummary).toEqual({ day: '2027-03-01', status: 'not-connected' });
    expect(r.body.jobs.backup.summary).toMatchObject({ status: 'complete', onedrive: 'not-connected' });
    const rows = all.filter((x) => x.job !== 'backup_onedrive');
    expect(rows.map((x) => x.job).sort()).toEqual(['backup', 'inactive', 'release', 'scan', 'sync']);
    for (const x of rows) {
      expect(x.lastOkAt?.toISOString(), x.job).toBe('2027-03-01T04:30:00.000Z');
      expect(x.lastStartedAt?.toISOString(), x.job).toBe('2027-03-01T04:30:00.000Z');
      expect(x.lastError, x.job).toBeNull();
    }
  });

  it('sync gets drift when due (first minutes of the hour or ?drift=1)', async () => {
    const realSync = () => {
      const f = fakes();
      delete f.sync;
      return f;
    };
    const drift = (r: Awaited<ReturnType<typeof runTick>>) => (r.body.jobs.sync.summary as { drift: string }).drift;
    at('2027-03-01T10:30:00Z');
    expect(drift(await runTick(h.deps as never, { elapsedMs: () => elapsed, runners: realSync() }))).toBe('not-due');
    at('2027-03-01T10:35:00Z');
    const url = new URL('https://dash.podu.dev/api/cron/tick?drift=1');
    // The fake provider has no drift planner: a due drift answers 'skipped'.
    expect(drift(await runTick(h.deps as never, { elapsedMs: () => elapsed, runners: realSync(), url }))).toBe('skipped');
    at('2027-03-01T11:00:00Z');
    expect(drift(await runTick(h.deps as never, { elapsedMs: () => elapsed, runners: realSync() }))).toBe('skipped');
  });
});

describe('/api/cron/tick route', () => {
  const call = (method: 'GET' | 'POST', auth?: string) =>
    route[method](new Request('https://dash.podu.dev/api/cron/tick', { method, headers: auth ? { authorization: auth } : {} }));

  it('maxDuration 60, force-dynamic, GET and POST', () => {
    expect(route.maxDuration).toBe(60);
    expect(route.dynamic).toBe('force-dynamic');
    expect(typeof route.GET).toBe('function');
    expect(typeof route.POST).toBe('function');
  });

  it('401 without or with a wrong bearer, 503 without CRON_SECRET; no work and no cron_runs rows', async () => {
    h.deps = new Proxy({}, { get: () => { throw new Error('deps touched'); } });
    for (const m of ['GET', 'POST'] as const) {
      const r = await call(m);
      expect(r.status).toBe(401);
      expect(r.headers.get('cache-control')).toBe('no-store');
      expect((await call(m, 'Bearer wrong')).status).toBe(401);
    }
    delete process.env.CRON_SECRET;
    expect((await call('GET', `Bearer ${SECRET}`)).status).toBe(503);
    expect(await db.select().from(cronRuns)).toEqual([]);
  });

  it('authorised GET and POST: 200 JSON per sub-job, no-store, no personal data', async () => {
    h.store = new FakeBackupStore();
    for (const m of ['GET', 'POST'] as const) {
      const r = await call(m, `Bearer ${SECRET}`);
      expect(r.status).toBe(200);
      expect(r.headers.get('cache-control')).toBe('no-store');
      const body = await r.json();
      expect(body.ok).toBe(true);
      expect(Object.keys(body.jobs)).toEqual([...TICK_JOBS]);
      expect(JSON.stringify(body)).not.toMatch(PERSONAL);
    }
    expect((await db.select().from(cronRuns)).map((x) => x.job)).not.toContain('tick');
  });
});
