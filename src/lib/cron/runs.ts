import { asc } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { cronRuns } from '@/db/schema';
import { logFailure } from './common';

/**
 * Last run of each cron job (shown in Admin system health). Best effort: a failed bookkeeping write is
 * logged by error class and never fails or changes the job. Summaries are the jobs' count answers (no personal data);
 * errors are short codes only: an error class name or `http_<status>`, never a message.
 */

const JOB_RE = /^[a-z][a-z0-9-]{0,31}$/;

/** The job name from the route path (`/api/cron/<job>`), or 'unknown'. */
export function jobName(url: URL): string {
  const last = url.pathname.replace(/\/+$/, '').split('/').pop() ?? '';
  return JOB_RE.test(last) ? last : 'unknown';
}

/** The class of a thrown value, safe to store. */
export const errorCode = (e: unknown): string => (e instanceof Error && /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(e.name) ? e.name : 'error');

async function safely(what: string, write: () => Promise<unknown>): Promise<void> {
  try {
    await write();
  } catch (e) {
    logFailure(what, e);
  }
}

export function cronRunStarted(db: () => Db, job: string, now = new Date()): Promise<void> {
  return safely('Cron bookkeeping (start) failed', () =>
    db().insert(cronRuns).values({ job, lastStartedAt: now }).onConflictDoUpdate({ target: cronRuns.job, set: { lastStartedAt: now } }),
  );
}

export function cronRunOk(db: () => Db, job: string, summary: unknown, now = new Date()): Promise<void> {
  const set = { lastOkAt: now, lastSummary: summary };
  return safely('Cron bookkeeping (ok) failed', () => db().insert(cronRuns).values({ job, ...set }).onConflictDoUpdate({ target: cronRuns.job, set }));
}

export function cronRunFailed(db: () => Db, job: string, code: string, summary?: unknown, now = new Date()): Promise<void> {
  const set = { lastErrorAt: now, lastError: code, ...(summary === undefined ? {} : { lastSummary: summary }) };
  return safely('Cron bookkeeping (error) failed', () => db().insert(cronRuns).values({ job, ...set }).onConflictDoUpdate({ target: cronRuns.job, set }));
}

/** Records only the latest summary, leaving the last good run and the last error as they are. */
export function cronRunSummary(db: () => Db, job: string, summary: unknown): Promise<void> {
  const set = { lastSummary: summary };
  return safely('Cron bookkeeping (summary) failed', () => db().insert(cronRuns).values({ job, ...set }).onConflictDoUpdate({ target: cronRuns.job, set }));
}

export type CronRun = typeof cronRuns.$inferSelect;

/** Every job's last run, by name (Admin overview). */
export async function listCronRuns(db: Db): Promise<CronRun[]> {
  return db.select().from(cronRuns).orderBy(asc(cronRuns.job));
}
