import { createHash, timingSafeEqual } from 'node:crypto';
import type { Db } from '@/db/client';
import { guarded, json } from '@/lib/api/http';
import { getDeps } from '@/lib/deps';
import { cronRunFailed, cronRunOk, cronRunStarted, errorCode, jobName } from './runs';

export const NO_STORE = { 'Cache-Control': 'no-store' } as const;

export type CronAuth = { ok: true } | { ok: false; response: Response };

// Hashing first gives two equal-length buffers, so the comparison is constant-time whatever the lengths.
const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest();

/**
 * `Authorization: Bearer $CRON_SECRET`, compared in constant time. 503 when CRON_SECRET is unset
 * (a deploy without it must not run jobs), 401 for a missing or wrong token. Never echoes either value.
 */
export function cronAuthorized(req: Request): CronAuth {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return { ok: false, response: json({ error: 'Cron is not configured.' }, 503, NO_STORE) };
  const header = req.headers.get('authorization') ?? '';
  const m = /^Bearer (.+)$/.exec(header);
  const given = m ? m[1] : '';
  const match = timingSafeEqual(digest(given), digest(secret));
  return given && match ? { ok: true } : { ok: false, response: json({ error: 'Unauthorized.' }, 401, NO_STORE) };
}

/** A job's answer: a count summary (200), or an explicit status with a body. Never names, emails or addresses. */
export type CronResult = Record<string, unknown>;
export type WithStatus = { status: number; body: CronResult };
export const hasStatus = (r: CronResult | WithStatus): r is WithStatus => typeof r.status === 'number' && typeof r.body === 'object' && r.body !== null;

/**
 * Shared cron route body: auth, the job, a no-store JSON answer; errors become a plain 500 (guarded). Each authorised
 * run is recorded in cron_runs under the path's last segment (start, then ok with the summary, or the error class /
 * `http_<status>`); bookkeeping is best effort and never fails the job. Nothing touches the database before auth.
 */
export function cronRoute(req: Request, job: (url: URL) => Promise<CronResult | WithStatus>, opts: { db?: () => Db } = {}): Promise<Response> {
  return guarded(async () => {
    const auth = cronAuthorized(req);
    if (!auth.ok) return auth.response;
    const url = new URL(req.url);
    const name = jobName(url);
    const db = opts.db ?? (() => getDeps().db);
    await cronRunStarted(db, name);
    let r: CronResult | WithStatus;
    try {
      r = await job(url);
    } catch (e) {
      await cronRunFailed(db, name, errorCode(e));
      throw e;
    }
    if (!hasStatus(r)) {
      await cronRunOk(db, name, r);
      return json(r, 200, NO_STORE);
    }
    if (r.status >= 400) await cronRunFailed(db, name, `http_${r.status}`, r.body);
    else await cronRunOk(db, name, r.body);
    return json(r.body, r.status, NO_STORE);
  });
}
