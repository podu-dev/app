import { createHmac } from 'node:crypto';
import ipaddr from 'ipaddr.js';
import { sql } from 'drizzle-orm';
import { rateLimits } from '@/db/schema';
import type { Db } from '@/db/client';

const DEV_SALT = 'podu-dev-rate-limit-salt';

function salt(): string {
  const s = process.env.RATE_LIMIT_SALT || process.env.AUTH_SECRET;
  if (s) return s;
  if (process.env.NODE_ENV === 'production') throw new Error('Rate limiting needs RATE_LIMIT_SALT or AUTH_SECRET to be set.');
  return DEV_SALT;
}

const PURPOSE = 'podu:ratelimit:v1\n';
const USER_PURPOSE = 'podu:ratelimit:user:v1\n';
const USER_SCOPE_PURPOSE = 'podu:ratelimit:user-scope:v1\n';

const hmacKey = (purpose: string, value: string): string => createHmac('sha256', salt()).update(purpose + value).digest('hex').slice(0, 32);

function clientOf(ip: string): string {
  const raw = ip.trim().toLowerCase();
  if (!ipaddr.isValid(raw)) return raw;
  const addr = ipaddr.process(raw);
  if (addr.kind() === 'ipv4') return addr.toString();
  const parts = (addr as ipaddr.IPv6).parts.slice(0, 4);
  return `${new ipaddr.IPv6([...parts, 0, 0, 0, 0]).toString()}/64`;
}

export function ipKey(ip: string | null): string {
  if (!ip || !ip.trim()) return 'unknown';
  return hmacKey(PURPOSE, clientOf(ip));
}

export function userKey(userId: number): string {
  return hmacKey(USER_PURPOSE, String(userId));
}

export function userScopeKey(userId: number, scope: string): string {
  return hmacKey(USER_SCOPE_PURPOSE, `${userId}:${scope}`);
}

export type RateWindow = { seconds: number; max: number };
export type HitResult = { ok: true } | { ok: false; retryAfter: number };

export async function hit(db: Db, bucket: string, key: string, windows: RateWindow[], now = new Date()): Promise<HitResult> {
  const ms = now.getTime();
  let retryAfter = 0;
  for (const w of windows) {
    const size = w.seconds * 1000;
    const start = Math.floor(ms / size) * size;
    const [row] = await db
      .insert(rateLimits)
      .values({ bucket: `${bucket}:${w.seconds}`, key, windowStart: new Date(start), hits: 1 })
      .onConflictDoUpdate({
        target: [rateLimits.bucket, rateLimits.key, rateLimits.windowStart],
        set: { hits: sql`${rateLimits.hits} + 1` },
      })
      .returning({ hits: rateLimits.hits });
    if (row.hits > w.max) retryAfter = Math.max(retryAfter, Math.ceil((start + size - ms) / 1000), 1);
  }
  return retryAfter > 0 ? { ok: false, retryAfter } : { ok: true };
}
