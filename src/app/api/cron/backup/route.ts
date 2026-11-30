import { cronRoute } from '@/lib/cron/auth';
import { BACKUP_BUDGET_MS, BACKUP_NOT_CONFIGURED, backupAnswer } from '@/lib/cron/backup';
import { runBackupJob } from '@/lib/cron/onedrive';
import { backupStore, getDeps } from '@/lib/deps';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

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
