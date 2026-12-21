import { createHmac } from 'node:crypto';
import ipaddr from 'ipaddr.js';
import { sql } from 'drizzle-orm';
import { rateLimits } from '@/db/schema';
import type { Db } from '@/db/client';

// Only used outside production when neither secret is set, so local dev and tests work without setup.
const DEV_SALT = 'podu-dev-rate-limit-salt';

function salt(): string {
  const s = process.env.RATE_LIMIT_SALT || process.env.AUTH_SECRET;
  if (s) return s;
  if (process.env.NODE_ENV === 'production') throw new Error('Rate limiting needs RATE_LIMIT_SALT or AUTH_SECRET to be set.');
  return DEV_SALT;
}

// The purpose labels keep these HMACs apart from each other and from any other use of the secret (AUTH_SECRET also
// signs challenges).
const PURPOSE = 'podu:ratelimit:v1\n';
const USER_PURPOSE = 'podu:ratelimit:user:v1\n';
const USER_SCOPE_PURPOSE = 'podu:ratelimit:user-scope:v1\n';

const hmacKey = (purpose: string, value: string): string => createHmac('sha256', salt()).update(purpose + value).digest('hex').slice(0, 32);

/**
 * The client a limit applies to: an IPv4 address (an IPv4-mapped IPv6 address counts as its IPv4 address), or the /64
 * prefix of an IPv6 address in canonical lower-case form (one host usually holds a whole /64). Anything that doesn't
 * parse is used trimmed and lower-cased.
 */
function clientOf(ip: string): string {
  const raw = ip.trim().toLowerCase();
  if (!ipaddr.isValid(raw)) return raw;
  const addr = ipaddr.process(raw); // unwraps ::ffff:a.b.c.d
  if (addr.kind() === 'ipv4') return addr.toString();
  const parts = (addr as ipaddr.IPv6).parts.slice(0, 4);
  return `${new ipaddr.IPv6([...parts, 0, 0, 0, 0]).toString()}/64`;
}

/**
 * The rate-limit key for a client IP: HMAC-SHA256(RATE_LIMIT_SALT or AUTH_SECRET, purpose label +
 * normalised client), first 32 hex characters, so the raw IP is never stored. A missing IP shares the 'unknown' key
 * (and so its limits).
 */
export function ipKey(ip: string | null): string {
  if (!ip || !ip.trim()) return 'unknown';
  return hmacKey(PURPOSE, clientOf(ip));
}

/** The rate-limit key for a signed-in user: like ipKey, under its own purpose label, so the user id is never stored. */
export function userKey(userId: number): string {
  return hmacKey(USER_PURPOSE, String(userId));
}

/**
 * The rate-limit key for one scope of a signed-in user (for example one of their pods): user id and scope hashed
 * together under their own purpose label, so neither the id nor the scope (a pod name) is stored in plain text.
 */
export function userScopeKey(userId: number, scope: string): string {
  return hmacKey(USER_SCOPE_PURPOSE, `${userId}:${scope}`);
}

export type RateWindow = { seconds: number; max: number };
export type HitResult = { ok: true } | { ok: false; retryAfter: number };

/**
 * Counts one hit for `key` in each fixed window (one upsert per window; bucket name `${bucket}:${seconds}`). Refuses when
 * any window is over its max, with `retryAfter` = whole seconds until that window ends (at least 1; the longest wait
 * when several are over). Hits keep counting while refused, which only keeps an abusive client refused.
 */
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
