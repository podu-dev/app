import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { podDdnsTokens } from '@/db/schema';
import type { PodRecords } from './records';
import type { Writer } from './service';

/**
 * Automatic IP update tokens: `podu_ddns_` and 32 random base62 characters (about 190 bits), a prefix secret scanners can
 * match. Only the SHA-256 hex digest is stored; the token itself is shown once and never logged.
 */
export const DDNS_TOKEN_PREFIX = 'podu_ddns_';
const BODY_LENGTH = 32;
const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
export const DDNS_TOKEN_RE = /^podu_ddns_[0-9A-Za-z]{32}$/;

/** A new token from the system's secure random source (randomInt draws without modulo bias). */
export function newDdnsToken(): string {
  let body = '';
  for (let i = 0; i < BODY_LENGTH; i++) body += BASE62[randomInt(BASE62.length)];
  return DDNS_TOKEN_PREFIX + body;
}

export const hashDdnsToken = (token: string): string => createHash('sha256').update(token, 'utf8').digest('hex');

/** Constant-time comparison of two hex digests; false for anything not the same length. */
export function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

/** A pod can use automatic updates only while its name has exactly one A record (and so no CNAME or NS). */
export function ddnsEligible(records: PodRecords): boolean {
  const at = records['@'];
  return !!at && at.CNAME === undefined && at.NS === undefined && Array.isArray(at.A) && at.A.length === 1;
}

/** Removes the pod's token, if any. Call inside the transaction that makes the pod ineligible. */
export async function dropDdnsToken(w: Writer, podId: number): Promise<void> {
  await w.delete(podDdnsTokens).where(eq(podDdnsTokens.podId, podId));
}
