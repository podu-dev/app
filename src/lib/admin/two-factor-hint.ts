import { createHmac, timingSafeEqual } from 'node:crypto';
import { PROVIDER_LABELS, type ProviderId } from '@/lib/auth/provider-ids';

const PURPOSE = 'podu:admin-2fa-hint:v1\n';
type Account = { provider: ProviderId; providerAccountId: string };

export const twoFactorHint = (provider: ProviderId): string =>
  `Admin needs two-factor authentication on your ${PROVIDER_LABELS[provider]} account. Turn it on, then sign out and sign in again.`;

export function hintValue(account: Account, secret: string | undefined = process.env.AUTH_SECRET): string | null {
  if (!secret) return null;
  return createHmac('sha256', secret).update(`${PURPOSE}${account.provider}:${account.providerAccountId}`).digest('base64url');
}

export function hintMatches(cookie: string | null | undefined, account: Account, secret: string | undefined = process.env.AUTH_SECRET): boolean {
  const expected = hintValue(account, secret);
  if (!expected || typeof cookie !== 'string') return false;
  const a = Buffer.from(cookie, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}
