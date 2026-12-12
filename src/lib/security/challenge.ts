import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export type ChallengeAction = 'claim' | 'name_request' | 'ddns_token';

const TTL_MS = 5 * 60_000;
const MAX_TOKEN_LENGTH = 512;

const PURPOSE = 'podu:challenge:v1\n';
const sign = (secret: string, payloadPart: string) => createHmac('sha256', secret).update(PURPOSE + payloadPart).digest('base64url');

export function issueChallenge(userId: number, action: ChallengeAction, now = Date.now()): string {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error('Challenge tokens need AUTH_SECRET to be set.');
  const payload = { u: userId, a: action, exp: now + TTL_MS, n: randomBytes(16).toString('base64url') };
  const part = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${part}.${sign(secret, part)}`;
}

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
