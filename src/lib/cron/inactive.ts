import { and, asc, eq, isNull, lte, sql } from 'drizzle-orm';
import { pods, users } from '@/db/schema';
import { notifyUser } from '@/lib/mail/notify';
import { inactiveWarning } from '@/lib/mail/templates';
import type { Deps } from '@/lib/pods/service';
import { clockOf, daysAfter, daysBefore, timeLeft, type TimeBudget } from './common';
import { prune, type PruneCounts, type PruneOptions } from './prune';
import { releasePod } from './release';

/** Warn after 90 days resolving but not reaching; release 14 days after the warning. */
export const INACTIVE_DAYS = 90;
export const WARNING_DAYS = 14;
const BATCH = 25;
/** Releases stop starting after this long, leaving time for pruning (each DNS delete may take seconds). */
const RELEASE_TIME_MS = 25_000;

export type InactiveSummary = { ok: true; warned: number; released: number; deferred: number; skipped: number; pruned: PruneCounts };

/**
 * Inactive lifecycle, then retention pruning. Only `broken` pods are touched, so a suspended,
 * deleting or recovered pod is never warned or released. Returns counts only.
 */
export async function runInactive(deps: Deps, opts: { releases?: TimeBudget; prune?: PruneOptions } = {}): Promise<InactiveSummary> {
  const now = clockOf(deps);
  const out = { warned: 0, released: 0, deferred: 0, skipped: 0 };

  const releaseOn = daysAfter(now, WARNING_DAYS);
  const toWarn = await deps.db
    .select({ id: pods.id, name: pods.name, email: users.email })
    .from(pods)
    .innerJoin(users, eq(users.id, pods.userId))
    .where(and(
      eq(pods.status, 'broken'),
      sql`(${pods.lastScan}->>'resolves') = 'true'`,
      lte(pods.brokenSince, daysBefore(now, INACTIVE_DAYS)),
      isNull(pods.inactiveWarnedAt),
    ))
    .orderBy(asc(pods.brokenSince), asc(pods.id))
    .limit(BATCH);
  for (const p of toWarn) {
    // Conditional: a pod that recovered or was taken down meanwhile, or that another run warned, is left alone.
    const [set] = await deps.db
      .update(pods)
      .set({ inactiveWarnedAt: now })
      .where(and(eq(pods.id, p.id), eq(pods.status, 'broken'), isNull(pods.inactiveWarnedAt)))
      .returning({ id: pods.id });
    if (!set) continue;
    out.warned++;
    await notifyUser(deps, p.email, inactiveWarning(p.name, releaseOn));
  }

  const toRelease = await deps.db
    .select()
    .from(pods)
    .where(and(eq(pods.status, 'broken'), lte(pods.inactiveWarnedAt, daysBefore(now, WARNING_DAYS))))
    .orderBy(asc(pods.inactiveWarnedAt), asc(pods.id))
    .limit(BATCH);
  const inTime = timeLeft(opts.releases ?? {}, RELEASE_TIME_MS);
  for (const p of toRelease) {
    if (!inTime()) break;
    out[await releasePod(deps, p, 'inactive')]++;
  }

  return { ok: true, ...out, pruned: await prune(deps, opts.prune) };
}
