import { sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { errorFacts } from '@/lib/api/http';

/** One database ping per instance at most this often; every other request reuses its answer. */
export const HEALTH_CACHE_MS = 10_000;
/** A ping slower than this counts as down. */
export const HEALTH_TIMEOUT_MS = 5_000;

let last: { at: number; ok: boolean } | null = null;
let inFlight: Promise<boolean> | null = null;

/** Test hook: drop the cached answer. */
export function resetHealthCache(): void {
  last = null;
  inFlight = null;
}

async function ping(db: () => Db): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), HEALTH_TIMEOUT_MS);
    });
    await Promise.race([db().execute(sql`select 1`), timeout]);
    return true;
  } catch (e) {
    // The error class and codes only, never messages (they can carry connection details).
    console.error('Health check failed', e instanceof Error ? e.name : 'unknown error', errorFacts(e));
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Whether the database answers `select 1` within HEALTH_TIMEOUT_MS. Each instance pings at most once per
 * HEALTH_CACHE_MS and concurrent callers share one ping, so traffic on the health route can't multiply into database
 * load. `db` is called only when a ping is due; if it throws (no DATABASE_URL), that counts as down.
 */
export async function databaseUp(db: () => Db, now = Date.now()): Promise<boolean> {
  if (last && now - last.at < HEALTH_CACHE_MS) return last.ok;
  inFlight ??= ping(db).finally(() => {
    inFlight = null;
  });
  const ok = await inFlight;
  last = { at: now, ok };
  return ok;
}
