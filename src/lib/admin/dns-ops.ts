import { and, count, desc, eq, ilike, isNotNull, or, sql, type SQL } from 'drizzle-orm';
import { dnsRecords, pods, sharedTxt, sharedTxtSync, users } from '@/db/schema';
import { PERMANENT_DNS_ERROR } from '@/lib/pods/constants';
import { podState, type PodState } from '@/lib/pods/lifecycle';
import type { Deps } from '@/lib/pods/service';
import { containsPattern } from './common';
import { cleanSearch } from '@/lib/text';

/**
 * Admin › DNS and journal: pods whose last DNS write failed, the write journal (the only proof that
 * Podu wrote a record), and the shared verification sets. Read-only; the one action is the existing Re-sync API.
 */

/** Statuses the Re-sync API accepts (src/lib/admin/pods.ts). */
const RESYNCABLE = ['active', 'pending', 'broken', 'reserved'];
const ERROR_MAX = 300;

export type DnsProblem = {
  id: number;
  name: string;
  owner: string;
  state: PodState;
  /** permanent: the provider refused the records for good (sync leaves it; Re-sync retries). retrying: the sync retries it. */
  kind: 'permanent' | 'retrying';
  /** The stored error text, without the "permanent: " prefix, capped. */
  error: string;
  updatedAt: string;
  canResync: boolean;
};

/** Pods with a DNS error: permanent ones first, then newest change first (100 at most). */
export async function dnsProblems(deps: Pick<Deps, 'db'>, now: Date, limit = 100): Promise<DnsProblem[]> {
  const rows = await deps.db
    .select({ p: pods, owner: users.login })
    .from(pods)
    .innerJoin(users, eq(users.id, pods.userId))
    .where(isNotNull(pods.dnsError))
    .orderBy(sql`case when ${pods.dnsError} like ${PERMANENT_DNS_ERROR + '%'} then 0 else 1 end`, desc(pods.updatedAt), desc(pods.id))
    .limit(limit);
  return rows.map(({ p, owner }) => {
    const permanent = (p.dnsError ?? '').startsWith(PERMANENT_DNS_ERROR);
    const text = permanent ? (p.dnsError ?? '').slice(PERMANENT_DNS_ERROR.length) : (p.dnsError ?? '');
    return {
      id: p.id,
      name: p.name,
      owner,
      state: podState(p, now),
      kind: permanent ? 'permanent' : 'retrying',
      error: text.length > ERROR_MAX ? `${text.slice(0, ERROR_MAX)}…` : text,
      updatedAt: p.updatedAt.toISOString(),
      canResync: RESYNCABLE.includes(p.status),
    };
  });
}

export const JOURNAL_TYPES = ['CNAME', 'A', 'TXT', 'MX', 'NS'] as const;
export const JOURNAL_PAGE = 50;
export type JournalQuery = { q: string; type: (typeof JOURNAL_TYPES)[number] | ''; page: number };
export type JournalRow = { id: number; type: string; name: string; value: string; podId: number; podName: string | null; writtenAt: string };

/** The journal query from the URL: search text (100 characters at most), a record type, a page. */
export function journalQuery(raw: { q?: string; type?: string; page?: string }): JournalQuery {
  const type = (JOURNAL_TYPES as readonly string[]).includes(raw.type ?? '') ? (raw.type as JournalQuery['type']) : '';
  const page = /^[1-9][0-9]{0,5}$/.test(raw.page ?? '') ? Number(raw.page) : 1;
  return { q: cleanSearch(raw.q), type, page };
}

/** One page of the write journal, newest first. The search matches the record name, its value or the pod's name. */
export async function listJournal(deps: Pick<Deps, 'db'>, q: JournalQuery, pageSize = JOURNAL_PAGE): Promise<{ rows: JournalRow[]; total: number }> {
  const filters: SQL[] = [];
  if (q.type) filters.push(eq(dnsRecords.type, q.type));
  if (q.q) {
    const like = containsPattern(q.q);
    filters.push(or(ilike(dnsRecords.name, like), ilike(dnsRecords.value, like), ilike(pods.name, like))!);
  }
  const where = filters.length ? and(...filters) : undefined;
  const [rows, [{ n }]] = await Promise.all([
    deps.db
      .select({ r: dnsRecords, podName: pods.name })
      .from(dnsRecords)
      .leftJoin(pods, eq(pods.id, dnsRecords.podId))
      .where(where)
      .orderBy(desc(dnsRecords.writtenAt), desc(dnsRecords.id))
      .limit(pageSize)
      .offset((q.page - 1) * pageSize),
    deps.db.select({ n: count() }).from(dnsRecords).leftJoin(pods, eq(pods.id, dnsRecords.podId)).where(where),
  ]);
  return {
    rows: rows.map(({ r, podName }) => ({ id: r.id, type: r.type, name: r.name, value: r.value, podId: r.podId, podName, writtenAt: r.writtenAt.toISOString() })),
    total: n,
  };
}

/** in_sync: DNS has the latest version. waiting: a change is not written yet (the sync picks it up). writing: a writer holds the lease. */
export type SharedSetState = 'in_sync' | 'waiting' | 'writing';
export type SharedSet = { label: string; values: number; version: number; appliedVersion: number; state: SharedSetState; leaseUntil: string | null; alertedAt: string | null };

/** Every shared verification set (`_vercel`) with its live value count. */
export async function sharedSets(deps: Pick<Deps, 'db'>, now: Date): Promise<SharedSet[]> {
  const [syncs, values] = await Promise.all([
    deps.db.select().from(sharedTxtSync).orderBy(sharedTxtSync.label),
    deps.db.select({ label: sharedTxt.label, n: count() }).from(sharedTxt).groupBy(sharedTxt.label),
  ]);
  const byLabel = new Map(values.map((v) => [v.label, v.n]));
  const labels = [...new Set([...syncs.map((s) => s.label), ...byLabel.keys()])].sort();
  return labels.map((label) => {
    const s = syncs.find((x) => x.label === label);
    const leased = !!s?.leaseUntil && s.leaseUntil.getTime() > now.getTime();
    const n = byLabel.get(label) ?? 0;
    const behind = s ? s.version > s.appliedVersion : n > 0;
    return {
      label,
      values: n,
      version: s?.version ?? 0,
      appliedVersion: s?.appliedVersion ?? 0,
      state: leased ? 'writing' : behind ? 'waiting' : 'in_sync',
      leaseUntil: leased ? s!.leaseUntil!.toISOString() : null,
      alertedAt: s?.alertedAt?.toISOString() ?? null,
    };
  });
}

export type SyncFacts = {
  pending: { tried: number; active: number; failed: number; permanent: number } | null;
  deleting: { tried: number; done: number; failed: number } | null;
  reserved: { tried: number; done: number; failed: number } | null;
  shared: { synced: number; failed: number; removed: number } | null;
  requests: number | null;
  budget: number | null;
  /** drift: 'not-due', 'skipped', 'budget', 'error', or the counts as words. */
  drift: string | null;
};

const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** The counts of the last sync run's summary (SyncSummary in src/lib/cron/sync.ts), read defensively. */
export function syncFacts(summary: unknown): SyncFacts | null {
  const s = rec(summary);
  if (!s || s.ok !== true) return null;
  const p = rec(s.pending);
  const d = rec(s.deleting);
  const r = rec(s.reserved);
  const sh = rec(s.shared);
  const dr = s.drift;
  const driftRec = rec(dr);
  let drift: string | null = typeof dr === 'string' ? dr : null;
  if (driftRec) {
    drift = driftRec.capped === true
      ? `Held back: over the deletion cap (${num(driftRec.deletes)} deletes)`
      : `${num(driftRec.deleted)} deleted, ${num(driftRec.reapplied)} re-applied, ${num(driftRec.reapplyFailed)} failed`;
  }
  return {
    pending: p ? { tried: num(p.tried), active: num(p.active), failed: num(p.failed), permanent: num(p.permanent) } : null,
    deleting: d ? { tried: num(d.tried), done: num(d.done), failed: num(d.failed) } : null,
    reserved: r ? { tried: num(r.tried), done: num(r.done), failed: num(r.failed) } : null,
    shared: sh ? { synced: num(sh.synced), failed: num(sh.failed), removed: num(sh.removed) } : null,
    requests: typeof s.requests === 'number' ? s.requests : null,
    budget: typeof s.budget === 'number' ? s.budget : null,
    drift,
  };
}
