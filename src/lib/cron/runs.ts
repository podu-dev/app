import { asc } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { cronRuns } from '@/db/schema';
import { logFailure } from './common';

const JOB_RE = /^[a-z][a-z0-9-]{0,31}$/;

export function jobName(url: URL): string {
  const last = url.pathname.replace(/\/+$/, '').split('/').pop() ?? '';
  return JOB_RE.test(last) ? last : 'unknown';
}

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

export function cronRunSummary(db: () => Db, job: string, summary: unknown): Promise<void> {
  const set = { lastSummary: summary };
  return safely('Cron bookkeeping (summary) failed', () => db().insert(cronRuns).values({ job, ...set }).onConflictDoUpdate({ target: cronRuns.job, set }));
}

export type CronRun = typeof cronRuns.$inferSelect;

export async function listCronRuns(db: Db): Promise<CronRun[]> {
  return db.select().from(cronRuns).orderBy(asc(cronRuns.job));
}
