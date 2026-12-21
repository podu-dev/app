import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export type ChallengeAction = 'claim' | 'name_request' | 'ddns_token';

const TTL_MS = 5 * 60_000;
const MAX_TOKEN_LENGTH = 512;

// The purpose label keeps this HMAC apart from any other use of AUTH_SECRET (the rate-limit key may share it).
const PURPOSE = 'podu:challenge:v1\n';
const sign = (secret: string, payloadPart: string) => createHmac('sha256', secret).update(PURPOSE + payloadPart).digest('base64url');

/**
 * A short-lived, signed permission to answer the reCAPTCHA v2 checkbox: issued when v3 asks for the
 * checkbox, bound to one user and one action, valid for 5 minutes. Format: base64url(JSON payload) + '.' + base64url(HMAC-SHA256(AUTH_SECRET, "podu:challenge:v1\n" + payloadPart)).
 * Throws when AUTH_SECRET is unset (the route's guarded() turns that into a 500).
 */
export function issueChallenge(userId: number, action: ChallengeAction, now = Date.now()): string {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error('Challenge tokens need AUTH_SECRET to be set.');
  const payload = { u: userId, a: action, exp: now + TTL_MS, n: randomBytes(16).toString('base64url') };
  const part = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${part}.${sign(secret, part)}`;
}

/** True only for a well-formed token signed with AUTH_SECRET, unexpired, for this user and action. Never throws. */
export function verifyChallenge(token: string, userId: number, action: ChallengeAction, now = Date.now()): boolean {
  const secret = process.env.AUTH_SECRET;
  if (!secret || typeof token !== 'string' || token.length > MAX_TOKEN_LENGTH) return false;
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return false;
  const [part, sig] = parts;
  const expected = Buffer.from(sign(secret, part), 'utf8');
  const given = Buffer.from(sig, 'utf8');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return false;
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
  } catch {
    return false;
  }
  if (!payload || typeof payload !== 'object') return false;
  const p = payload as { u?: unknown; a?: unknown; exp?: unknown };
  return p.u === userId && p.a === action && typeof p.exp === 'number' && Number.isFinite(p.exp) && now <= p.exp;
}
