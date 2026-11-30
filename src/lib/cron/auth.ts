import { createHash, timingSafeEqual } from 'node:crypto';
import type { Db } from '@/db/client';
import { guarded, json } from '@/lib/api/http';
import { getDeps } from '@/lib/deps';
import { cronRunFailed, cronRunOk, cronRunStarted, errorCode, jobName } from './runs';

export const NO_STORE = { 'Cache-Control': 'no-store' } as const;

export type CronAuth = { ok: true } | { ok: false; response: Response };

const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest();

export function cronAuthorized(req: Request): CronAuth {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return { ok: false, response: json({ error: 'Cron is not configured.' }, 503, NO_STORE) };
  const header = req.headers.get('authorization') ?? '';
  const m = /^Bearer (.+)$/.exec(header);
  const given = m ? m[1] : '';
  const match = timingSafeEqual(digest(given), digest(secret));
  return given && match ? { ok: true } : { ok: false, response: json({ error: 'Unauthorized.' }, 401, NO_STORE) };
}

export type CronResult = Record<string, unknown>;
export type WithStatus = { status: number; body: CronResult };
export const hasStatus = (r: CronResult | WithStatus): r is WithStatus => typeof r.status === 'number' && typeof r.body === 'object' && r.body !== null;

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
