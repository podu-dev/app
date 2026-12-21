import type { Db } from '@/db/client';
import { hit, ipKey, userKey, userScopeKey, type RateWindow } from '@/lib/security/rate-limit';
import { clientIp, tooMany } from './http';

/** A route's limit: its bucket in rate_limits, the fixed windows, and the message of its 429. */
export type Limit = { bucket: string; windows: RateWindow[]; error: string };
type LimitDeps = { db: Db; now?: () => Date };

const WAIT = 'Too many requests. Wait a minute and try again.';

/**
 * Every signed-in write (claim, edit, delete, shared TXT, name / NS / MX requests): one bucket per user, counted before
 * the body is read, so failed attempts count too and can't drive unlimited reCAPTCHA, Safe Browsing or DoH calls. The
 * services' own hourly change limits still apply to the changes that pass.
 */
export const USER_WRITES: Limit = {
  bucket: 'user-write',
  windows: [
    { seconds: 60, max: 20 },
    { seconds: 3600, max: 120 },
  ],
  error: WAIT,
};

/**
 * The signed-in lists (GET /api/pods, /api/name-requests, /api/ns-requests, /api/mx-requests): one bucket per user,
 * generous enough for any page use (each page load reads one or two), tight enough that a stolen session can't hammer
 * the database.
 */
export const USER_LISTS: Limit = {
  bucket: 'user-list',
  windows: [
    { seconds: 60, max: 120 },
    { seconds: 3600, max: 1200 },
  ],
  error: WAIT,
};

/**
 * Every admin write (adminAction: decisions, takedowns, bans, limits, reserved names, resync, mail test/disconnect),
 * per admin, counted after the admin and CSRF checks and before the body is read. Generous for a moderation session.
 */
export const ADMIN_WRITES: Limit = {
  bucket: 'admin-write',
  windows: [
    { seconds: 60, max: 60 },
    { seconds: 3600, max: 600 },
  ],
  error: WAIT,
};

/**
 * Starting or finishing a sign-in (GitHub or GitLab), per client address: the /api/auth signin/* and callback/* routes
 * and the sign-in page's server actions share this bucket. One sign-in is about two hits, so the limits stay generous for
 * people behind a shared address.
 */
export const SIGN_IN_LIMIT: Limit = {
  bucket: 'auth',
  windows: [
    { seconds: 60, max: 20 },
    { seconds: 3600, max: 100 },
  ],
  error: 'Too many sign-in attempts. Wait a minute and try again.',
};

async function limitKey(deps: LimitDeps, key: string, limit: Limit): Promise<Response | null> {
  const now = (deps.now ?? (() => new Date()))();
  const r = await hit(deps.db, limit.bucket, key, limit.windows, now);
  return r.ok ? null : tooMany(limit.error, r.retryAfter);
}

/** Counts one hit for the request's client address (hashed, see clientIp); the 429 response when over, else null. */
export const limitByIp = (deps: LimitDeps, req: { headers: Headers }, limit: Limit): Promise<Response | null> => limitKey(deps, ipKey(clientIp(req)), limit);

/** Counts one hit for a signed-in user (hashed id); the 429 response when over, else null. */
export const limitByUser = (deps: LimitDeps, userId: number, limit: Limit): Promise<Response | null> => limitKey(deps, userKey(userId), limit);

/** Like limitByUser, counted separately for each `scope` of that user (for example one of their pods); both hashed. */
export const limitByUserScope = (deps: LimitDeps, userId: number, scope: string, limit: Limit): Promise<Response | null> =>
  limitKey(deps, userScopeKey(userId, scope), limit);

export { WAIT as LIMIT_WAIT_MESSAGE };
