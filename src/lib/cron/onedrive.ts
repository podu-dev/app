import { eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { cronRuns } from '@/db/schema';
import { runOneDriveBackup, type OneDriveBudget, type OneDriveOptions, type OneDriveResult, type OneDriveStatus } from '@/lib/backup/onedrive';
import type { BackupStore } from '@/lib/backup/store';
import { mailConfigFromEnv } from '@/lib/mail/config';
import { loadMailKey } from '@/lib/mail/token-crypto';
import type { Deps } from '@/lib/pods/service';
import { backupAnswer, runBackup, type BackupAnswer, type BackupRunResult } from './backup';
import { clockOf, logFailure } from './common';
import { cronRunFailed, cronRunOk, cronRunSummary, errorCode, type CronRun } from './runs';

/**
 * The OneDrive copy as a step of the nightly backup job (the tick and /api/cron/backup). It runs once the off-site
 * backup reports today's copy complete (made now or already there) and only until today's OneDrive outcome is final.
 * Its outcome is kept in cron_runs under ONEDRIVE_JOB: lastOkAt = the last upload, lastErrorAt/lastError = the last
 * failure, lastSummary = the latest final outcome `{ day, status }`. Not having enough time is not an outcome: nothing
 * is recorded and the backup job stays due (tick isDue). Nothing here changes the backup job's HTTP answer.
 */

export const ONEDRIVE_JOB = 'backup_onedrive';
/** Outcomes that end today's OneDrive step (an error waits for the next night). */
export const ONEDRIVE_FINAL: ReadonlySet<string> = new Set<OneDriveStatus>(['uploaded', 'not-allowed', 'not-connected', 'error']);

const utcDay = (d: Date) => d.toISOString().slice(0, 10);
const record = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** Today's final OneDrive status from its cron_runs row, or null when today has none yet. */
export function oneDriveFinalFor(run: Pick<CronRun, 'lastSummary'> | undefined, day: string): OneDriveStatus | null {
  const s = record(run?.lastSummary);
  return s.day === day && typeof s.status === 'string' && ONEDRIVE_FINAL.has(s.status) ? (s.status as OneDriveStatus) : null;
}

export type OneDriveEnv = Pick<OneDriveOptions, 'config' | 'key' | 'fetchImpl' | 'requestTimeoutMs' | 'simpleMaxBytes' | 'chunkBytes'>;

/** The mail settings and token key from the environment (null parts: not connected). Never logged. */
export function oneDriveEnv(env: Record<string, string | undefined> = process.env): OneDriveEnv {
  const key = loadMailKey(env.MAIL_TOKEN_KEY);
  return { config: mailConfigFromEnv(env), key: key.ok ? key.key : null };
}

async function recordOutcome(db: Db, r: OneDriveResult, at: Date): Promise<void> {
  const summary: Record<string, unknown> = { day: r.day, status: r.status };
  if (r.pruneError) summary.prune = r.pruneError;
  const dbf = () => db;
  if (r.status === 'uploaded') await cronRunOk(dbf, ONEDRIVE_JOB, summary, at);
  else if (r.status === 'error') await cronRunFailed(dbf, ONEDRIVE_JOB, r.code ?? 'error', summary, at);
  else if (r.status !== 'skipped-budget') await cronRunSummary(dbf, ONEDRIVE_JOB, summary);
}

/**
 * The OneDrive step after a backup run: null when the run did not report today's copy complete; today's earlier final
 * status when there is one; else the status of a new attempt (recorded). Never throws.
 */
export async function oneDriveStep(deps: Pick<Deps, 'db' | 'now'>, backup: BackupRunResult, budget: OneDriveBudget, env: OneDriveEnv): Promise<OneDriveStatus | null> {
  const now = clockOf(deps);
  const today = utcDay(now);
  if (!backup.ok || (backup.status !== 'complete' && backup.status !== 'exists') || backup.day !== today) return null;
  try {
    const [run] = await deps.db.select().from(cronRuns).where(eq(cronRuns.job, ONEDRIVE_JOB));
    const done = oneDriveFinalFor(run, today);
    if (done) return done;
    const r = await runOneDriveBackup(deps, { ...env, budget });
    await recordOutcome(deps.db, r, clockOf(deps));
    return r.status;
  } catch (e) {
    logFailure('OneDrive backup step failed', e);
    await cronRunFailed(() => deps.db, ONEDRIVE_JOB, errorCode(e), { day: today, status: 'error' }, clockOf(deps));
    return 'error';
  }
}

/**
 * The backup job: the off-site backup, then the OneDrive step inside the same budget. The answer is the backup's own
 * (backupAnswer), with the OneDrive status word added to its body when the step ran.
 */
export async function runBackupJob(deps: Pick<Deps, 'db' | 'now'>, store: BackupStore, budget: OneDriveBudget, env: OneDriveEnv = oneDriveEnv()): Promise<BackupAnswer> {
  const r = await runBackup(deps, store, budget);
  const answer = backupAnswer(r);
  const word = await oneDriveStep(deps, r, budget, env);
  return word ? { status: answer.status, body: { ...answer.body, onedrive: word } } : answer;
}
