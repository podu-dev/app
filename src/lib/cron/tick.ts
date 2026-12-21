import { eq, sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { cronRuns } from '@/db/schema';
import { backupStore, dnsProvider } from '@/lib/deps';
import type { Deps } from '@/lib/pods/service';
import { hasStatus, type CronResult, type WithStatus } from './auth';
import { BACKUP_NOT_CONFIGURED, backupAnswer } from './backup';
import { clockOf, DAY_MS, logFailure } from './common';
import { runInactive } from './inactive';
import { runBackupJob } from './onedrive';
import { runReserveCron } from './reserve';
import { cronRunFailed, cronRunOk, errorCode, type CronRun } from './runs';
import { runScan } from './scan';
import { driftDue, runSync } from './sync';

/**
 * One cron call every 5 minutes runs whichever jobs are due, each recorded in cron_runs under its own name (so
 * Admin keeps showing them separately). Due-ness comes from each job's last good run:
 * - sync: every call;
 * - scan: no good run in the last 30 minutes (each run picks the pods that are due: weekly, daily in a pod's first
 *   week, and at once after a retarget; src/lib/cron/scan.ts);
 * - inactive / release: no good run since the latest 03:00 / 04:00 UTC (a missed day runs on the next call);
 * - backup: every call from 02:00 to 02:59 UTC (later calls answer 'exists'), and after that window until the last
 *   run reports today's copy complete and its OneDrive step did not run short of time (`onedrive: 'skipped-budget'`).
 * Jobs run in TICK_JOBS order inside one time budget; a job starts only with MIN_START_MS left, else it waits for the
 * next call. Two calls never run the same job at once (claimJob).
 */

export const TICK_JOBS = ['sync', 'backup', 'inactive', 'release', 'scan'] as const;
export type TickJob = (typeof TICK_JOBS)[number];

/** The whole call (Vercel stops a function at 60 s). */
export const TICK_BUDGET_MS = 50_000;
/** A job starts only with at least this much of the call left. */
export const MIN_START_MS = 15_000;
/** Room kept for one unit of work running past a job's budget. */
export const HEADROOM_MS = 10_000;
/** Each job's own budget inside the call (sync is shorter here than alone: its leftovers wait 5 minutes). */
export const JOB_BUDGET_MS: Record<TickJob, number> = { sync: 25_000, backup: 40_000, inactive: 25_000, release: 40_000, scan: 30_000 };
/** Retention pruning inside the inactive job gets at most this much. */
export const PRUNE_BUDGET_MS = 20_000;
/** A claim older than this is free again (a run that crashed never records its end). */
export const CLAIM_HOLD_MS = 90_000;
export const SCAN_EVERY_MS = 30 * 60_000;
export const INACTIVE_HOUR_UTC = 3;
export const RELEASE_HOUR_UTC = 4;
export const BACKUP_HOUR_UTC = 2;

export type JobStatus = 'ran' | 'skipped-not-due' | 'skipped-budget' | 'skipped-busy' | 'error';
/** `error` is a short code only: an error class, `http_<status>`, or the job's own error word. */
export type JobReport = { status: JobStatus; summary?: unknown; error?: string };
export type TickBody = { ok: boolean; jobs: Record<TickJob, JobReport> };

export type JobContext = { deps: Deps; now: Date; url: URL; budget: { budgetMs: number; elapsedMs: () => number } };
export type JobRunner = (ctx: JobContext) => Promise<CronResult | WithStatus>;

export type TickOptions = {
  /** The request URL (`?drift=1` forces the sync drift). */
  url?: URL;
  /** Milliseconds since the call started (tests use a fake). */
  elapsedMs?: () => number;
  /** Replaces job runners (tests plug slow or failing fakes). */
  runners?: Partial<Record<TickJob, JobRunner>>;
};

const RUNNERS: Record<TickJob, JobRunner> = {
  sync: ({ deps, now, url, budget }) => runSync({ ...deps, dns: dnsProvider() }, { drift: driftDue(url, now), ...budget }),
  backup: async ({ deps, budget }) => {
    const store = backupStore();
    return store ? runBackupJob(deps, store, budget) : backupAnswer(BACKUP_NOT_CONFIGURED);
  },
  inactive: ({ deps, budget }) => runInactive(deps, { releases: budget, prune: { ...budget, budgetMs: Math.min(budget.budgetMs, PRUNE_BUDGET_MS) } }),
  release: ({ deps, budget }) => runReserveCron(deps, budget),
  scan: ({ deps, budget }) => runScan(deps, budget),
};

const utcDay = (d: Date) => d.toISOString().slice(0, 10);
const dayStart = (d: Date) => Date.parse(`${utcDay(d)}T00:00:00Z`);

/** The latest `hour`:00 UTC at or before `now`. */
function latestBoundary(now: Date, hour: number): number {
  const today = dayStart(now) + hour * 3_600_000;
  return now.getTime() >= today ? today : today - DAY_MS;
}

/**
 * True when the last run reported today's backup copy complete (made now or already there) and its OneDrive step did
 * not stop for lack of time (any other OneDrive word, or none, is done for today).
 */
function backupDoneToday(run: Pick<CronRun, 'lastOkAt' | 'lastSummary'>, now: Date): boolean {
  const s = run.lastSummary;
  if (!run.lastOkAt || run.lastOkAt.getTime() < dayStart(now) || !s || typeof s !== 'object') return false;
  const { status, day, onedrive } = s as Record<string, unknown>;
  return (status === 'complete' || status === 'exists') && day === utcDay(now) && onedrive !== 'skipped-budget';
}

/** Whether `job` is due at `now`, from its cron_runs row (undefined: never recorded). */
export function isDue(job: TickJob, run: Pick<CronRun, 'lastOkAt' | 'lastSummary'> | undefined, now: Date): boolean {
  const okAt = run?.lastOkAt?.getTime() ?? null;
  switch (job) {
    case 'sync':
      return true;
    case 'scan':
      return okAt === null || now.getTime() - okAt >= SCAN_EVERY_MS;
    case 'inactive':
      return okAt === null || okAt < latestBoundary(now, INACTIVE_HOUR_UTC);
    case 'release':
      return okAt === null || okAt < latestBoundary(now, RELEASE_HOUR_UTC);
    case 'backup':
      if (now.getUTCHours() === BACKUP_HOUR_UTC) return true;
      if (now.getTime() < dayStart(now) + BACKUP_HOUR_UTC * 3_600_000) return false;
      return !run || !backupDoneToday(run, now);
  }
}

const ts = (d: Date | null) => (d ? sql`${d.toISOString()}::timestamptz` : sql`null::timestamptz`);

/**
 * Marks `job` started at `now` in one statement, unless another run holds it (started within CLAIM_HOLD_MS and not
 * finished since) or finished it after `seenOkAt` was read. The row lock makes the check and the write atomic, so
 * two calls can't both claim. `seenOkAt` came back as a JS Date (milliseconds), so the stored value is compared at
 * that precision. True when claimed.
 */
export async function claimJob(db: Db, job: TickJob, now: Date, seenOkAt: Date | null): Promise<boolean> {
  const c = cronRuns;
  const running = sql`(${c.lastStartedAt} is not null and ${c.lastStartedAt} > ${ts(new Date(now.getTime() - CLAIM_HOLD_MS))}
    and ${c.lastStartedAt} > coalesce(${c.lastOkAt}, '-infinity'::timestamptz)
    and ${c.lastStartedAt} > coalesce(${c.lastErrorAt}, '-infinity'::timestamptz))`;
  const rows = await db
    .insert(c)
    .values({ job, lastStartedAt: now })
    .onConflictDoUpdate({ target: c.job, set: { lastStartedAt: now }, setWhere: sql`not ${running} and date_trunc('milliseconds', ${c.lastOkAt}) is not distinct from ${ts(seenOkAt)}` })
    .returning({ job: c.job });
  return rows.length === 1;
}

const ERROR_WORD = /^[a-z][a-z ]{0,39}$/;

/** A short code for an error answer: the job's own error word when it is one, else `http_<status>`. */
function answerCode(r: WithStatus): string {
  const word = r.body.error;
  return typeof word === 'string' && ERROR_WORD.test(word) ? word : `http_${r.status}`;
}

async function runJob(deps: Deps, job: TickJob, runner: JobRunner, url: URL, elapsed: () => number): Promise<JobReport> {
  const db = () => deps.db;
  const now = clockOf(deps);
  try {
    const [run] = await deps.db.select().from(cronRuns).where(eq(cronRuns.job, job));
    if (!isDue(job, run, now)) return { status: 'skipped-not-due' };
    const left = TICK_BUDGET_MS - elapsed();
    if (left < MIN_START_MS) return { status: 'skipped-budget' };
    if (!(await claimJob(deps.db, job, now, run?.lastOkAt ?? null))) return { status: 'skipped-busy' };
    const start = elapsed();
    const budget = { budgetMs: Math.min(JOB_BUDGET_MS[job], left - HEADROOM_MS), elapsedMs: () => elapsed() - start };
    let r: CronResult | WithStatus;
    try {
      r = await runner({ deps, now, url, budget });
    } catch (e) {
      logFailure(`Cron tick: ${job} failed`, e);
      await cronRunFailed(db, job, errorCode(e), undefined, clockOf(deps));
      return { status: 'error', error: errorCode(e) };
    }
    if (!hasStatus(r)) {
      await cronRunOk(db, job, r, clockOf(deps));
      return { status: 'ran', summary: r };
    }
    if (r.status >= 400) {
      await cronRunFailed(db, job, `http_${r.status}`, r.body, clockOf(deps));
      return { status: 'error', error: answerCode(r) };
    }
    await cronRunOk(db, job, r.body, clockOf(deps));
    return { status: 'ran', summary: r.body };
  } catch (e) {
    // Reading or claiming the job's row failed: the job did not start.
    logFailure(`Cron tick: ${job} could not start`, e);
    return { status: 'error', error: errorCode(e) };
  }
}

/** Runs the due jobs in order; 500 when any job errored (a stale backup included), else 200. Counts only. */
export async function runTick(deps: Deps, opts: TickOptions = {}): Promise<{ status: number; body: TickBody }> {
  const started = Date.now();
  const elapsed = opts.elapsedMs ?? (() => Date.now() - started);
  const url = opts.url ?? new URL('https://localhost/api/cron/tick');
  const jobs = {} as Record<TickJob, JobReport>;
  for (const job of TICK_JOBS) jobs[job] = await runJob(deps, job, opts.runners?.[job] ?? RUNNERS[job], url, elapsed);
  const ok = TICK_JOBS.every((j) => jobs[j].status !== 'error');
  return { status: ok ? 200 : 500, body: { ok, jobs } };
}
