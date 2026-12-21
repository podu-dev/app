import { eq } from 'drizzle-orm';
import { pods, users } from '@/db/schema';
import type { Deps } from '@/lib/pods/service';

/** A full pods row as the cron jobs read it. */
export type PodRow = typeof pods.$inferSelect;

export const DAY_MS = 86_400_000;
export const clockOf = (d: Pick<Deps, 'now'>): Date => (d.now ?? (() => new Date()))();
export const daysBefore = (now: Date, days: number) => new Date(now.getTime() - days * DAY_MS);
export const daysAfter = (now: Date, days: number) => new Date(now.getTime() + days * DAY_MS);

/** The same instant `months` calendar months earlier (UTC). */
export function monthsBefore(now: Date, months: number): Date {
  const d = new Date(now.getTime());
  d.setUTCMonth(d.getUTCMonth() - months);
  return d;
}

/** The pod owner's notice address, or null. Read just before mailing, never logged. */
export async function ownerEmail(deps: Pick<Deps, 'db'>, userId: number): Promise<string | null> {
  const [u] = await deps.db.select({ email: users.email }).from(users).where(eq(users.id, userId));
  return u?.email ?? null;
}

/**
 * Where a health alert (a pod not reaching its target) goes: the owner's notice address, or null when they turned health
 * alerts off in Account and data (users.notify_health) or have no address. Reminders, releases, takedowns and decisions
 * use ownerEmail: they always go.
 */
export async function healthAlertEmail(deps: Pick<Deps, 'db'>, userId: number): Promise<string | null> {
  const [u] = await deps.db.select({ email: users.email, notifyHealth: users.notifyHealth }).from(users).where(eq(users.id, userId));
  return u?.notifyHealth ? u.email : null;
}

/** Runs `fn` over `items`, at most `size` at a time, in order. */
export async function inChunks<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>, keepGoing: () => boolean = () => true): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length && keepGoing(); i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  return out;
}

/** Logs a failure by error class only: messages can carry names, addresses or provider detail. */
export function logFailure(what: string, e: unknown): void {
  console.error(what, e instanceof Error ? e.name : 'unknown error');
}

/** Wall-clock budget for one run (Vercel stops a function at 60 s). `elapsedMs` is injectable for tests. */
export type TimeBudget = { budgetMs?: number; elapsedMs?: () => number };

/** True while the run is inside its time budget. */
export function timeLeft(opts: TimeBudget, defaultMs: number): () => boolean {
  const started = Date.now();
  const elapsed = opts.elapsedMs ?? (() => Date.now() - started);
  const budget = opts.budgetMs ?? defaultMs;
  return () => elapsed() < budget;
}
