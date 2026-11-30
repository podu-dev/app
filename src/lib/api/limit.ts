import type { Db } from '@/db/client';
import { hit, ipKey, userKey, userScopeKey, type RateWindow } from '@/lib/security/rate-limit';
import { clientIp, tooMany } from './http';

export type Limit = { bucket: string; windows: RateWindow[]; error: string };
type LimitDeps = { db: Db; now?: () => Date };

const WAIT = 'Too many requests. Wait a minute and try again.';

export const USER_WRITES: Limit = {
  bucket: 'user-write',
  windows: [
    { seconds: 60, max: 20 },
    { seconds: 3600, max: 120 },
  ],
  error: WAIT,
};

export const USER_LISTS: Limit = {
  bucket: 'user-list',
  windows: [
    { seconds: 60, max: 120 },
    { seconds: 3600, max: 1200 },
  ],
  error: WAIT,
};

export const ADMIN_WRITES: Limit = {
  bucket: 'admin-write',
  windows: [
    { seconds: 60, max: 60 },
    { seconds: 3600, max: 600 },
  ],
  error: WAIT,
};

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

export const limitByIp = (deps: LimitDeps, req: { headers: Headers }, limit: Limit): Promise<Response | null> => limitKey(deps, ipKey(clientIp(req)), limit);

export const limitByUser = (deps: LimitDeps, userId: number, limit: Limit): Promise<Response | null> => limitKey(deps, userKey(userId), limit);

export const limitByUserScope = (deps: LimitDeps, userId: number, scope: string, limit: Limit): Promise<Response | null> =>
  limitKey(deps, userScopeKey(userId, scope), limit);

export { WAIT as LIMIT_WAIT_MESSAGE };
