import { and, asc, eq, isNull, lte, or, sql } from 'drizzle-orm';
import { auditLog, pods } from '@/db/schema';
import { notifyUser } from '@/lib/mail/notify';
import { reserveReminder } from '@/lib/mail/templates';
import type { Deps } from '@/lib/pods/service';
import { clockOf, DAY_MS, daysAfter, ownerEmail, timeLeft, type PodRow, type TimeBudget } from './common';
import { releasePod } from './release';

/** Reminders go out when this many days (or fewer) are left on the pointing clock. */
export const REMINDER_DAYS = [7, 1] as const;
type ReminderDays = (typeof REMINDER_DAYS)[number];
/** Pods looked at per run, soonest clock end first; the rest wait for the next day's run. */
const BATCH = 500;
/** Work stops starting after this long (Vercel stops a function at 60 s; a DNS delete or a mail may take seconds). */
const RUN_TIME_MS = 40_000;

export type ReserveSummary = { ok: true; released: number; deferred: number; reminded7: number; reminded1: number; skipped: number };

const MARKER = { 7: pods.reminder7At, 1: pods.reminder1At } as const;

/**
 * Sends one reminder at most once. The marker is set by a conditional update first (still reserved, marker unset,
 * clock still inside the window), with its audit row in the same transaction; only the run that set it mails. A mail
 * that then fails is not retried (at most once). The 1-day marker also sets the 7-day one, so a first run with one day
 * left sends only the 1-day reminder.
 */
async function remind(deps: Deps, pod: PodRow, daysLeft: ReminderDays, now: Date): Promise<boolean> {
  const until = pod.reservedUntil!;
  const set = daysLeft === 1 ? { reminder1At: now, reminder7At: sql`coalesce(${pods.reminder7At}, ${now.toISOString()}::timestamptz)` } : { reminder7At: now };
  const done = await deps.db.transaction(async (tx) => {
    const [row] = await tx
      .update(pods)
      .set(set)
      .where(and(eq(pods.id, pod.id), eq(pods.status, 'reserved'), isNull(MARKER[daysLeft]), lte(pods.reservedUntil, daysAfter(now, daysLeft))))
      .returning({ id: pods.id });
    if (!row) return false;
    await tx.insert(auditLog).values({ userId: null, actor: 'system', action: 'reserve_reminder', podName: pod.name, before: null, after: { daysLeft }, createdAt: now });
    return true;
  });
  // The mail names the days really left (rounded up): a late run (cron down) must not say 7 with 2 left.
  const shown = Math.max(1, Math.ceil((until.getTime() - now.getTime()) / DAY_MS));
  if (done) await notifyUser(deps, await ownerEmail(deps, pod.userId), reserveReminder(pod.name, Math.min(shown, daysLeft), until));
  return done;
}

/**
 * Daily (04:00 UTC, POST|GET /api/cron/release): the 14-day pointing clock of reserved pods. One pass, soonest first:
 * a run-out clock (reserved_until <= now) releases the pod (reason `unpointed`); otherwise with at most 1 day left the
 * 1-day reminder, with at most 7 days left the 7-day reminder, each once. "At most N days left" is
 * reserved_until - now <= N days, so a pod claimed at day 0 gets its 7-day reminder from day 7 exactly. Only `reserved`
 * pods are read: a pointed, suspended (taken down, banned owner) or deleting pod is never touched. Every step is
 * conditional, so reruns and concurrent runs never mail twice. Returns counts only.
 */
export async function runReserveCron(deps: Deps, opts: TimeBudget = {}): Promise<ReserveSummary> {
  const now = clockOf(deps);
  const out: ReserveSummary = { ok: true, released: 0, deferred: 0, reminded7: 0, reminded1: 0, skipped: 0 };
  const due = await deps.db
    .select()
    .from(pods)
    .where(and(
      eq(pods.status, 'reserved'),
      or(
        lte(pods.reservedUntil, now),
        and(lte(pods.reservedUntil, daysAfter(now, 1)), isNull(pods.reminder1At)),
        and(lte(pods.reservedUntil, daysAfter(now, 7)), isNull(pods.reminder7At)),
      ),
    ))
    .orderBy(asc(pods.reservedUntil), asc(pods.id))
    .limit(BATCH);
  const inTime = timeLeft(opts, RUN_TIME_MS);
  for (const pod of due) {
    if (!inTime()) break;
    const until = pod.reservedUntil;
    if (!until) continue;
    if (until <= now) {
      out[await releasePod(deps, pod, 'unpointed')]++;
      continue;
    }
    // With at most 1 day left only the 1-day reminder is due (the 7-day one is then never sent late).
    const step: ReminderDays | null = until.getTime() - now.getTime() <= DAY_MS ? (pod.reminder1At ? null : 1) : pod.reminder7At ? null : 7;
    if (step === null) continue;
    if (await remind(deps, pod, step, now)) out[step === 1 ? 'reminded1' : 'reminded7']++;
    else out.skipped++;
  }
  return out;
}
