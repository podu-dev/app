import { randomUUID } from 'node:crypto';
import { BACKUP_DAYS } from '@/lib/retention';
import { SCHEMA, SQL } from '@/lib/backup/sql';
import { BackupStoreError, type BackupRow, type BackupStmt, type BackupStore } from '@/lib/backup/store';
import { BACKUP_SHAPE_VERSION, BACKUP_TABLES, chunkRows, readSnapshot, snapshotDigest, type BackupTableName, type Chunk } from '@/lib/backup/tables';
import type { Deps } from '@/lib/pods/service';
import { clockOf, DAY_MS, logFailure, timeLeft, type TimeBudget } from './common';

/** One run's lease on its day. Longer than a whole run can last (Vercel stops a function at 60 s). */
export const BACKUP_LEASE_MS = 120_000;
/** Default time budget: stops writing with room left to finish a batch, mark the day and answer inside 60 s. */
export const BACKUP_BUDGET_MS = 40_000;
/** One store request: at most this many chunks and about this many bytes (the request body has a size limit). */
export const BATCH_CHUNKS = 8;
export const BATCH_BYTES = 2 * 1024 * 1024;
/** A day still 'writing' this many days later is abandoned and removed. */
export const STALE_WRITING_DAYS = 2;
/** The newest complete day older than this many days (or none at all) makes a partial or busy run a failure. */
export const STALE_BACKUP_DAYS = 2;
/** For this long after midnight UTC, a run first finishes yesterday's unfinished ('writing') day. */
export const RESUME_GRACE_MS = 3_600_000;

export type BackupCounts = Record<BackupTableName, number>;
export type BackupRunResult =
  | { ok: true; status: 'complete'; day: string; tables: BackupCounts; chunks: number; written: number; dropped: number; removedDays: number }
  | { ok: true; status: 'exists'; day: string }
  | { ok: true; status: 'busy'; day: string; stale: boolean }
  | { ok: true; status: 'partial'; day: string; written: number; remaining: number; stale: boolean }
  | { ok: false; skipped: 'not-configured' }
  | { ok: false; error: 'store' };

export type BackupOptions = TimeBudget & { owner?: string };

/** A backup run as a cron answer: an HTTP status and a body of counts or a short error. */
export type BackupAnswer = { status: number; body: Record<string, unknown> };
export const BACKUP_NOT_CONFIGURED: BackupRunResult = { ok: false, skipped: 'not-configured' };

/**
 * Maps a run to its cron answer: 503 when the store is not configured, 502 when the store failed, 500 'backup stale'
 * for a partial or busy run while the newest complete copy is too old (or there is none), 202 for any other partial
 * run (call again: it continues), else 200 with the result.
 */
export function backupAnswer(r: BackupRunResult): BackupAnswer {
  if (!r.ok) return 'skipped' in r ? { status: 503, body: { error: 'backup not configured' } } : { status: 502, body: { ok: false, error: 'backup store failed' } };
  if ((r.status === 'partial' || r.status === 'busy') && r.stale) return { status: 500, body: { ok: false, error: 'backup stale' } };
  return { status: r.status === 'partial' ? 202 : 200, body: r };
}

const utcDay = (d: Date) => d.toISOString().slice(0, 10);
const dayMinus = (day: string, n: number) => utcDay(new Date(Date.parse(`${day}T00:00:00Z`) - n * DAY_MS));
const key = (tbl: string, seq: number) => `${tbl}\u0000${seq}`;

/** Groups chunk writes into store requests of bounded count and size. */
function batches(chunks: Chunk[]): Chunk[][] {
  const out: Chunk[][] = [];
  let cur: Chunk[] = [];
  let bytes = 0;
  for (const c of chunks) {
    const size = Buffer.byteLength(c.data, 'utf8');
    if (cur.length && (cur.length >= BATCH_CHUNKS || bytes + size > BATCH_BYTES)) {
      out.push(cur);
      cur = [];
      bytes = 0;
    }
    cur.push(c);
    bytes += size;
  }
  if (cur.length) out.push(cur);
  return out;
}

/**
 * Days to remove ("the last 14 daily snapshots"): complete days beyond the newest BACKUP_DAYS
 * complete ones, counted, never by age (after an outage the old copies stay until newer ones replace them), and
 * 'writing' days older than STALE_WRITING_DAYS. Today is never removed here.
 */
export function daysToRemove(today: string, rows: { day: string; status: string }[]): string[] {
  const staleBefore = dayMinus(today, STALE_WRITING_DAYS - 1);
  const complete = rows.filter((r) => r.status === 'complete').map((r) => r.day).sort().reverse();
  const keep = new Set(complete.slice(0, BACKUP_DAYS));
  return rows
    .filter((r) => r.day !== today && (r.status === 'complete' ? !keep.has(r.day) : r.day < staleBefore))
    .map((r) => r.day)
    .sort();
}

/**
 * Nightly off-site backup: one snapshot per UTC day in the libSQL store.
 * - A complete day → 'exists' (no-op). Another run holding the day's lease → 'busy' (writes nothing).
 * - Reads every backed-up table in one read-only repeatable-read transaction, splits the rows into chunks and writes
 *   only the chunks the store does not already hold with the same hash, then removes leftover chunks and marks the
 *   day complete. Every write is fenced by the lease in the same statement.
 * - Out of time → 'partial': the day stays 'writing' (never restorable) and the lease is released. The next call reads
 *   the database afresh and rewrites only the chunks that differ, so the finished day is exactly one consistent read.
 *   Within RESUME_GRACE_MS after midnight UTC a run first finishes yesterday's 'writing' day (a run started at 23:50
 *   finishes after midnight under its own date); later, an unfinished yesterday is left for the stale cleanup.
 * - 'partial' and 'busy' carry `stale`: no complete day newer than STALE_BACKUP_DAYS days (the route then fails, so a
 *   backup that never finishes is noticed).
 * - After completing, removes old days (daysToRemove).
 * Returns counts only. Logs by error class only; never row data, the URL or the token.
 */
export async function runBackup(deps: Pick<Deps, 'db' | 'now'>, store: BackupStore | null, opts: BackupOptions = {}): Promise<BackupRunResult> {
  if (!store) return { ok: false, skipped: 'not-configured' };
  const inTime = timeLeft(opts, BACKUP_BUDGET_MS);
  const now = clockOf(deps);
  const today = utcDay(now);
  let day = today;
  const owner = opts.owner ?? randomUUID();
  let claimed = false;
  try {
    await store.batch(SCHEMA.map((s) => ({ sql: s, args: [] })));
    if (now.getTime() - Date.parse(`${today}T00:00:00Z`) < RESUME_GRACE_MS) {
      const yesterday = dayMinus(today, 1);
      if ((await snapshotRow(store, yesterday))?.status === 'writing') day = yesterday;
    }
    const busy = async (): Promise<BackupRunResult> => ({ ok: true, status: 'busy', day, stale: await isStale(store, today) });
    const before = await snapshotRow(store, day);
    if (before?.status === 'complete') return { ok: true, status: 'exists', day };

    await store.execute({ sql: SQL.claim, args: [day, BACKUP_SHAPE_VERSION, now.toISOString(), owner, now.getTime() + BACKUP_LEASE_MS, now.getTime()] });
    const mine = await snapshotRow(store, day);
    if (mine?.status === 'complete') return { ok: true, status: 'exists', day };
    if (mine?.lease_owner !== owner) return await busy();
    claimed = true;

    const data = await readSnapshot(deps.db);
    const chunks = BACKUP_TABLES.flatMap((t) => chunkRows(t.name, data[t.name]));
    const wanted = new Set(chunks.map((c) => key(c.tbl, c.seq)));
    const stored = new Map((await store.execute({ sql: SQL.chunkIndex, args: [day] })).rows.map((r) => [key(String(r.tbl), Number(r.seq)), r.sha256]));
    const toWrite = chunks.filter((c) => stored.get(key(c.tbl, c.seq)) !== c.sha256);
    const toDrop = [...stored.keys()].filter((k) => !wanted.has(k));

    let written = 0;
    for (const group of batches(toWrite)) {
      if (!inTime()) {
        await store.execute({ sql: SQL.release, args: [day, owner] });
        claimed = false;
        return { ok: true, status: 'partial', day, written, remaining: toWrite.length - written, stale: await isStale(store, today) };
      }
      const results = await store.batch(group.map((c) => ({ sql: SQL.putChunk, args: [day, c.tbl, c.seq, c.rows, c.sha256, c.data, day, owner] })));
      // A fenced write that changed nothing means another run took the lease over: stop without marking anything.
      if (results.some((r) => r.rowsAffected !== 1)) return await busy();
      written += group.length;
    }
    if (toDrop.length) {
      const drops: BackupStmt[] = toDrop.map((k) => {
        const [tbl, seq] = k.split('\u0000');
        return { sql: SQL.dropChunk, args: [day, tbl, Number(seq), day, owner] };
      });
      await store.batch(drops);
    }

    const tables = Object.fromEntries(BACKUP_TABLES.map((t) => [t.name, data[t.name].length])) as BackupCounts;
    const done = await store.execute({
      sql: SQL.complete,
      args: [clockOf(deps).toISOString(), JSON.stringify(tables), snapshotDigest(chunks), day, owner],
    });
    if (done.rowsAffected !== 1) return await busy();
    claimed = false;

    const removedDays = await removeOldDays(store, today, clockOf(deps).getTime());
    return { ok: true, status: 'complete', day, tables, chunks: chunks.length, written, dropped: toDrop.length, removedDays };
  } catch (e) {
    logFailure('Backup failed', e);
    if (claimed) await store.execute({ sql: SQL.release, args: [day, owner] }).catch((err) => logFailure('Backup lease release failed', err));
    if (e instanceof BackupStoreError) return { ok: false, error: 'store' };
    throw e;
  } finally {
    store.close();
  }
}

async function snapshotRow(store: BackupStore, day: string): Promise<BackupRow | undefined> {
  return (await store.execute({ sql: SQL.getSnapshot, args: [day] })).rows[0];
}

/** True when no complete day exists or the newest is older than STALE_BACKUP_DAYS days. */
async function isStale(store: BackupStore, today: string): Promise<boolean> {
  const rows = (await store.execute({ sql: SQL.listSnapshots, args: [] })).rows;
  const newest = rows.filter((r) => r.status === 'complete').map((r) => String(r.day)).sort().at(-1);
  return !newest || newest < dayMinus(today, STALE_BACKUP_DAYS);
}

async function removeOldDays(store: BackupStore, today: string, nowMs: number): Promise<number> {
  const rows = (await store.execute({ sql: SQL.listSnapshots, args: [] })).rows.map((r) => ({ day: String(r.day), status: String(r.status) }));
  const days = daysToRemove(today, rows);
  for (const d of days) {
    await store.batch([
      { sql: SQL.deleteDayChunks, args: [d, d, nowMs] },
      { sql: SQL.deleteDay, args: [d, nowMs] },
    ]);
  }
  return days.length;
}
