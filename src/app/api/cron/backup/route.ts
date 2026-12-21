import { cronRoute } from '@/lib/cron/auth';
import { BACKUP_BUDGET_MS, BACKUP_NOT_CONFIGURED, backupAnswer } from '@/lib/cron/backup';
import { runBackupJob } from '@/lib/cron/onedrive';
import { backupStore, getDeps } from '@/lib/deps';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// Nightly off-site backup. 503 when the backup store is not configured (checked before the database is touched),
// 202 when the run ran out of time (call again: it continues), 502 when the store fails. A partial or busy run while
// the newest complete copy is more than 2 days old (or there is none) answers 500 {ok:false, error:'backup stale'}
// (after doing its work), so a backup that never finishes is flagged. The mapping lives in backupAnswer. Once today's
// copy is complete, the OneDrive copy runs in the same time budget; its status word is added to the body and never
// changes the answer.
function handler(req: Request) {
  return cronRoute(req, async () => {
    const store = backupStore();
    if (!store) return backupAnswer(BACKUP_NOT_CONFIGURED);
    const started = Date.now();
    return runBackupJob(getDeps(), store, { budgetMs: BACKUP_BUDGET_MS, elapsedMs: () => Date.now() - started });
  });
}

export const GET = handler;
export const POST = handler;
