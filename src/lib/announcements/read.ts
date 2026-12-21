import { unstable_cache } from 'next/cache';
import { and, desc, eq, gt, isNull, or } from 'drizzle-orm';
import { getDb, type Db } from '@/db/client';
import { announcements } from '@/db/schema';
import { ANNOUNCEMENTS_TAG, AUDIENCES, KINDS, TONES, WHERES, type Announcement } from './rules';

/**
 * The announcements pages may show, read through a 60 s cache that an admin save refreshes at once. The read never
 * slows or breaks a page: it gives up after READ_LIMIT_MS, and any failure reads as "no announcements".
 */

export const READ_LIMIT_MS = 1500;
export const CACHE_SECONDS = 60;
/** After a failed or slow read, this server instance skips the read for this long, so an outage costs one wait. */
export const BACKOFF_MS = 30_000;

/** Until when (ms) reads are skipped in this instance; 0 when not backing off. */
let backoffUntil = 0;

/** Forgets a back-off (tests). */
export function resetAnnouncementsBackoff(): void {
  backoffUntil = 0;
}

const PUBLIC_COLUMNS = {
  id: announcements.id,
  kind: announcements.kind,
  tone: announcements.tone,
  title: announcements.title,
  body: announcements.body,
  linkText: announcements.linkText,
  linkUrl: announcements.linkUrl,
  where: announcements.where,
  audience: announcements.audience,
  enabled: announcements.enabled,
  startsAt: announcements.startsAt,
  endsAt: announcements.endsAt,
  showOnce: announcements.showOnce,
  createdAt: announcements.createdAt,
  updatedAt: announcements.updatedAt,
};

/**
 * Enabled rows that have not ended at `now`, newest first. Rows not started yet are included, so a scheduled message
 * appears on time while the cached list is reused; pickAnnouncements applies the start.
 */
export async function queryActive(db: Db, now: Date): Promise<Announcement[]> {
  return db
    .select(PUBLIC_COLUMNS)
    .from(announcements)
    .where(and(eq(announcements.enabled, true), or(isNull(announcements.endsAt), gt(announcements.endsAt, now))))
    .orderBy(desc(announcements.createdAt), desc(announcements.id));
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v);
const strOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string';

/** A Date from a Date or its JSON string; undefined when unreadable. */
function dateOf(v: unknown): Date | undefined {
  const d = v instanceof Date ? v : typeof v === 'string' ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d : undefined;
}
function dateOrNull(v: unknown): Date | null | undefined {
  return v === null ? null : dateOf(v);
}

/** Rows back from the cache's JSON: dates as Dates; a row that doesn't have the expected shape is dropped. */
export function reviveAnnouncements(raw: unknown): Announcement[] {
  if (!Array.isArray(raw)) return [];
  const out: Announcement[] = [];
  for (const r of raw) {
    if (!isObj(r)) continue;
    const createdAt = dateOf(r.createdAt);
    const updatedAt = dateOf(r.updatedAt);
    const startsAt = dateOrNull(r.startsAt);
    const endsAt = dateOrNull(r.endsAt);
    if (
      typeof r.id !== 'number' ||
      !oneOf(KINDS, r.kind) ||
      !oneOf(TONES, r.tone) ||
      !oneOf(WHERES, r.where) ||
      !oneOf(AUDIENCES, r.audience) ||
      typeof r.title !== 'string' ||
      typeof r.body !== 'string' ||
      !strOrNull(r.linkText) ||
      !strOrNull(r.linkUrl) ||
      typeof r.enabled !== 'boolean' ||
      typeof r.showOnce !== 'boolean' ||
      !createdAt ||
      !updatedAt ||
      startsAt === undefined ||
      endsAt === undefined
    ) {
      continue;
    }
    out.push({
      id: r.id,
      kind: r.kind,
      tone: r.tone,
      title: r.title,
      body: r.body,
      linkText: r.linkText,
      linkUrl: r.linkUrl,
      where: r.where,
      audience: r.audience,
      enabled: r.enabled,
      startsAt,
      endsAt,
      showOnce: r.showOnce,
      createdAt,
      updatedAt,
    });
  }
  return out;
}

let cachedLoad: (() => Promise<unknown>) | undefined;

/** The cached query, built on first use. Each refill reads the time afresh. */
function defaultLoad(): Promise<unknown> {
  cachedLoad ??= unstable_cache(() => queryActive(getDb(), new Date()), [ANNOUNCEMENTS_TAG], { revalidate: CACHE_SECONDS, tags: [ANNOUNCEMENTS_TAG] });
  return cachedLoad();
}

export type ReadOptions = {
  /** Where the rows come from; defaults to the cached query. */
  load?: () => Promise<unknown>;
  limitMs?: number;
  /** The clock in ms for the back-off; defaults to Date.now. */
  clock?: () => number;
};

type Outcome = { rows: unknown } | { failed: true } | { timedOut: true };

/**
 * The enabled, not yet ended announcements, or null when the read failed or was slower than the limit (then one short
 * console line with no details). After such a failure it answers null at once for BACKOFF_MS without reading; the
 * next read after that tries again, and a success clears the back-off. Never throws.
 */
export async function readAnnouncements(opts: ReadOptions = {}): Promise<Announcement[] | null> {
  const clock = opts.clock ?? Date.now;
  if (clock() < backoffUntil) return null;
  const load = opts.load ?? defaultLoad;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // The read keeps both outcomes inside this promise, so a failure after the time limit is never unhandled.
  const read: Promise<Outcome> = (async () => load())().then(
    (rows) => ({ rows }),
    () => ({ failed: true }),
  );
  const limit = new Promise<Outcome>((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true }), opts.limitMs ?? READ_LIMIT_MS);
  });
  const out = await Promise.race([read, limit]);
  clearTimeout(timer);
  if ('rows' in out) {
    backoffUntil = 0;
    return reviveAnnouncements(out.rows);
  }
  backoffUntil = clock() + BACKOFF_MS;
  console.warn('timedOut' in out ? 'announcements: read timed out' : 'announcements: read failed');
  return null;
}

/** The same for pages (pass them to pickAnnouncements): a failed or slow read gives []. Never throws. */
export async function activeAnnouncements(opts: ReadOptions = {}): Promise<Announcement[]> {
  return (await readAnnouncements(opts)) ?? [];
}
