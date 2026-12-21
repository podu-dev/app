import { sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { errorFacts } from '@/lib/api/http';
import { effectivePodLimit } from '@/lib/pods/service';

/**
 * The numbers beside "My Pods" and "Requests" in the sidebar, and the user's pod limit for the "Pods used" meter (the
 * personal limit, or the default; see effectivePodLimit).
 */
export type ChromeCounts = { pods: number; openRequests: number; limit: number };
/** The numbers beside the Admin group's "Reports" and "Requests" in the sidebar. */
export type AdminNavCounts = { openReports: number; openQueue: number };
/** What the sidebar draws: the user's counts, and the admin counts for admins only (null for everyone else). */
export type DashCounts = ChromeCounts & { admin: AdminNavCounts | null };

type Row = Record<string, unknown>;
const rowsOf = (r: unknown): Row[] => (Array.isArray(r) ? r : ((r as { rows?: Row[] }).rows ?? []));
const int = (v: unknown): number => {
  const n = Number(v);
  return Number.isSafeInteger(n) && n >= 0 ? n : 0;
};

/** Every pod the user owns (any state, as My Pods lists them) and their open NS, MX and name requests. */
const userColumns = (userId: number) => sql`
      (select count(*) from pods where user_id = ${userId})::int as pods,
      (select pod_limit from users where id = ${userId}) as pod_limit,
      ((select count(*) from ns_requests r join pods p on p.id = r.pod_id where p.user_id = ${userId} and r.status = 'open')
      + (select count(*) from mx_requests r join pods p on p.id = r.pod_id where p.user_id = ${userId} and r.status = 'open')
      + (select count(*) from name_requests where user_id = ${userId} and status = 'open'))::int as open_requests`;

/** Open abuse reports, and open NS + MX + name requests from everyone (the admin queue). */
const adminColumns = sql`
      (select count(*) from abuse_reports where status = 'open')::int as open_reports,
      ((select count(*) from ns_requests where status = 'open')
      + (select count(*) from mx_requests where status = 'open')
      + (select count(*) from name_requests where status = 'open'))::int as open_queue`;

const limitOf = (v: unknown): number => (v === null || v === undefined ? effectivePodLimit({ podLimit: null }) : effectivePodLimit({ podLimit: int(v) }));
const userOf = (row: Row | undefined): ChromeCounts => ({ pods: int(row?.pods), openRequests: int(row?.open_requests), limit: limitOf(row?.pod_limit) });
const adminOf = (row: Row | undefined): AdminNavCounts => ({ openReports: int(row?.open_reports), openQueue: int(row?.open_queue) });

/** One round trip: the user's own numbers. */
export async function userChromeCounts(db: Db, userId: number): Promise<ChromeCounts> {
  const [row] = rowsOf(await db.execute(sql`select ${userColumns(userId)}`));
  return userOf(row);
}

/**
 * Everything the sidebar shows, in one round trip: the user's numbers, plus the admin numbers only when `admin` (the
 * signed-in account is in the admins table). For anyone else the admin counts are never queried, so they can't reach the page.
 */
export async function dashCounts(db: Db, userId: number, admin: boolean): Promise<DashCounts> {
  const res = await db.execute(admin ? sql`select ${userColumns(userId)}, ${adminColumns}` : sql`select ${userColumns(userId)}`);
  const [row] = rowsOf(res);
  return { ...userOf(row), admin: admin ? adminOf(row) : null };
}

/**
 * The counts, or null when the query fails: the badges are a nicety, so the chrome still draws (the page reports its
 * own errors). Logged like guarded(): the error class and codes, never messages.
 */
export async function countsOrNull<T>(what: string, load: () => Promise<T>): Promise<T | null> {
  try {
    return await load();
  } catch (e) {
    console.error(`${what} counts failed`, e instanceof Error ? e.name : 'unknown error', errorFacts(e));
    return null;
  }
}
