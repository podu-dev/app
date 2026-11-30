import { unstable_cache } from 'next/cache';
import { and, desc, eq, gt, isNull, or } from 'drizzle-orm';
import { getDb, type Db } from '@/db/client';
import { announcements } from '@/db/schema';
import { ANNOUNCEMENTS_TAG, AUDIENCES, KINDS, TONES, WHERES, type Announcement } from './rules';

export const READ_LIMIT_MS = 1500;
export const CACHE_SECONDS = 60;
export const BACKOFF_MS = 30_000;

let backoffUntil = 0;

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

function dateOf(v: unknown): Date | undefined {
  const d = v instanceof Date ? v : typeof v === 'string' ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d : undefined;
}
function dateOrNull(v: unknown): Date | null | undefined {
  return v === null ? null : dateOf(v);
}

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

function defaultLoad(): Promise<unknown> {
  cachedLoad ??= unstable_cache(() => queryActive(getDb(), new Date()), [ANNOUNCEMENTS_TAG], { revalidate: CACHE_SECONDS, tags: [ANNOUNCEMENTS_TAG] });
  return cachedLoad();
}

export type ReadOptions = {
  load?: () => Promise<unknown>;
  limitMs?: number;
  clock?: () => number;
};

type Outcome = { rows: unknown } | { failed: true } | { timedOut: true };

export async function readAnnouncements(opts: ReadOptions = {}): Promise<Announcement[] | null> {
  const clock = opts.clock ?? Date.now;
  if (clock() < backoffUntil) return null;
  const load = opts.load ?? defaultLoad;
  let timer: ReturnType<typeof setTimeout> | undefined;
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

export async function activeAnnouncements(opts: ReadOptions = {}): Promise<Announcement[]> {
  return (await readAnnouncements(opts)) ?? [];
}
