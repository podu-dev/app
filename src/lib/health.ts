import { sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { errorFacts } from '@/lib/api/http';

export const HEALTH_CACHE_MS = 10_000;
export const HEALTH_TIMEOUT_MS = 5_000;

let last: { at: number; ok: boolean } | null = null;
let inFlight: Promise<boolean> | null = null;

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
    console.error('Health check failed', e instanceof Error ? e.name : 'unknown error', errorFacts(e));
    return false;
  } finally {
    clearTimeout(timer);
  }
}

export async function databaseUp(db: () => Db, now = Date.now()): Promise<boolean> {
  if (last && now - last.at < HEALTH_CACHE_MS) return last.ok;
  inFlight ??= ping(db).finally(() => {
    inFlight = null;
  });
  const ok = await inFlight;
  last = { at: now, ok };
  return ok;
}
