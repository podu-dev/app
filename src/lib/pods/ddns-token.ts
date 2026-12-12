import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { podDdnsTokens } from '@/db/schema';
import type { PodRecords } from './records';
import type { Writer } from './service';

export const DDNS_TOKEN_PREFIX = 'podu_ddns_';
const BODY_LENGTH = 32;
const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
export const DDNS_TOKEN_RE = /^podu_ddns_[0-9A-Za-z]{32}$/;

export function newDdnsToken(): string {
  let body = '';
  for (let i = 0; i < BODY_LENGTH; i++) body += BASE62[randomInt(BASE62.length)];
  return DDNS_TOKEN_PREFIX + body;
}

export const hashDdnsToken = (token: string): string => createHash('sha256').update(token, 'utf8').digest('hex');

export function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8');
  const y = Buffer.from(b, 'utf8');
  return x.length === y.length && timingSafeEqual(x, y);
}

export function ddnsEligible(records: PodRecords): boolean {
  const at = records['@'];
  return !!at && at.CNAME === undefined && at.NS === undefined && Array.isArray(at.A) && at.A.length === 1;
}

export async function dropDdnsToken(w: Writer, podId: number): Promise<void> {
  await w.delete(podDdnsTokens).where(eq(podDdnsTokens.podId, podId));
}
