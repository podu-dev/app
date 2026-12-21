import { createHmac, timingSafeEqual } from 'node:crypto';
import { PROVIDER_LABELS, type ProviderId } from '@/lib/auth/provider-ids';

/**
 * The value of the two-factor hint cookie: HMAC-SHA256(AUTH_SECRET, purpose label + the sign-in account). It is set
 * when an admin account signs in while its provider says two-factor authentication is off, and only that account's session
 * can match it, so the hint on the Admin 404 is shown to that person alone. No database work. Without AUTH_SECRET
 * there is no hint.
 */

const PURPOSE = 'podu:admin-2fa-hint:v1\n';
type Account = { provider: ProviderId; providerAccountId: string };

/** The hint for an admin account at this provider. */
export const twoFactorHint = (provider: ProviderId): string =>
  `Admin needs two-factor authentication on your ${PROVIDER_LABELS[provider]} account. Turn it on, then sign out and sign in again.`;

export function hintValue(account: Account, secret: string | undefined = process.env.AUTH_SECRET): string | null {
  if (!secret) return null;
  return createHmac('sha256', secret).update(`${PURPOSE}${account.provider}:${account.providerAccountId}`).digest('base64url');
}

/** True when `cookie` is the hint value for this account. Never throws. */
export function hintMatches(cookie: string | null | undefined, account: Account, secret: string | undefined = process.env.AUTH_SECRET): boolean {
  const expected = hintValue(account, secret);
  if (!expected || typeof cookie !== 'string') return false;
  const a = Buffer.from(cookie, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}
