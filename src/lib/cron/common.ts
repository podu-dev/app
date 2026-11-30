import { eq } from 'drizzle-orm';
import { pods, users } from '@/db/schema';
import type { Deps } from '@/lib/pods/service';

export type PodRow = typeof pods.$inferSelect;

export const DAY_MS = 86_400_000;
export const clockOf = (d: Pick<Deps, 'now'>): Date => (d.now ?? (() => new Date()))();
export const daysBefore = (now: Date, days: number) => new Date(now.getTime() - days * DAY_MS);
export const daysAfter = (now: Date, days: number) => new Date(now.getTime() + days * DAY_MS);

export function monthsBefore(now: Date, months: number): Date {
  const d = new Date(now.getTime());
  d.setUTCMonth(d.getUTCMonth() - months);
  return d;
}

export async function ownerEmail(deps: Pick<Deps, 'db'>, userId: number): Promise<string | null> {
  const [u] = await deps.db.select({ email: users.email }).from(users).where(eq(users.id, userId));
  return u?.email ?? null;
}

export async function healthAlertEmail(deps: Pick<Deps, 'db'>, userId: number): Promise<string | null> {
  const [u] = await deps.db.select({ email: users.email, notifyHealth: users.notifyHealth }).from(users).where(eq(users.id, userId));
  return u?.notifyHealth ? u.email : null;
}

export async function inChunks<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>, keepGoing: () => boolean = () => true): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length && keepGoing(); i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(fn))));
  return out;
}

export function logFailure(what: string, e: unknown): void {
  console.error(what, e instanceof Error ? e.name : 'unknown error');
}

export type TimeBudget = { budgetMs?: number; elapsedMs?: () => number };

export function timeLeft(opts: TimeBudget, defaultMs: number): () => boolean {
  const started = Date.now();
  const elapsed = opts.elapsedMs ?? (() => Date.now() - started);
  const budget = opts.budgetMs ?? defaultMs;
  return () => elapsed() < budget;
}
