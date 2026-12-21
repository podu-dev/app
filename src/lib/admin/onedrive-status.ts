import { eq } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { cronRuns, mailConnection } from '@/db/schema';
import { ONEDRIVE_JOB } from '@/lib/cron/onedrive';
import type { CronRun } from '@/lib/cron/runs';
import type { MailState } from '@/lib/mail/connection';
import { hasFilesScope } from '@/lib/mail/scopes';

/**
 * The one line Admin › Email and Admin › System show about the nightly OneDrive copy. Facts only: never a URL, a
 * token or a file's contents. Read from the database (the connection's granted scopes and the step's cron_runs row).
 */

export type OneDriveFacts = {
  /** The mail connection was granted OneDrive file access. */
  filesAllowed: boolean;
  run: Pick<CronRun, 'lastOkAt' | 'lastErrorAt' | 'lastError'> | null;
};
/** `lastCopy` (YYYY-MM-DD, UTC) only when the backup is on and its last run succeeded: Admin › System shows OK + the day. */
export type OneDriveLine = { tone: 'ok' | 'warn' | 'bad' | 'info'; text: string; lastCopy?: string };

const CODE_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function oneDriveLine(mail: MailState, f: OneDriveFacts): OneDriveLine {
  if (mail !== 'connected') return { tone: 'warn', text: 'OneDrive backup: off (mail is not connected).' };
  if (!f.filesAllowed) return { tone: 'warn', text: 'OneDrive backup needs one more permission. Sign in again in Admin › Email.' };
  const okAt = f.run?.lastOkAt?.getTime() ?? null;
  const errAt = f.run?.lastErrorAt?.getTime() ?? null;
  if (errAt !== null && (okAt === null || errAt > okAt)) {
    const code = f.run?.lastError && CODE_RE.test(f.run.lastError) ? f.run.lastError : 'error';
    return { tone: 'bad', text: `OneDrive backup failed last time (${code}).` };
  }
  if (okAt !== null) {
    const day = new Date(okAt).toISOString().slice(0, 10);
    return { tone: 'ok', text: `OneDrive backup: on, last copy ${day}.`, lastCopy: day };
  }
  return { tone: 'info', text: 'OneDrive backup: on, no copy yet.' };
}

export async function readOneDriveFacts(db: Db): Promise<OneDriveFacts> {
  const [[conn], [run]] = await Promise.all([
    db.select({ grantedScopes: mailConnection.grantedScopes }).from(mailConnection).where(eq(mailConnection.id, 1)),
    db.select({ lastOkAt: cronRuns.lastOkAt, lastErrorAt: cronRuns.lastErrorAt, lastError: cronRuns.lastError }).from(cronRuns).where(eq(cronRuns.job, ONEDRIVE_JOB)),
  ]);
  return { filesAllowed: hasFilesScope(conn?.grantedScopes ?? null), run: run ?? null };
}
