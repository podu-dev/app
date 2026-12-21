import { and, asc, count, desc, eq, ilike, notInArray, or, sql, type SQL } from 'drizzle-orm';
import { pods, users } from '@/db/schema';
import { PERMANENT_DNS_ERROR } from '@/lib/pods/constants';
import { podState, type PodState, type PodStateKey } from '@/lib/pods/lifecycle';
import type { Deps } from '@/lib/pods/service';
import { aiFlagged } from '@/lib/security/ai-flag';
import { cleanSearch } from '@/lib/text';
import { containsPattern, prefixPattern } from './common';

/**
 * Admin › Pods: every pod with a search (pod name or owner), a filter on the lifecycle state
 * (src/lib/pods/lifecycle.ts, the one status model), a whitelisted sort and bounded pages. The state filter is the
 * SQL form of podState; tests/admin/pod-list.test.ts checks the two agree for every combination.
 */

export const POD_FILTERS = ['all', 'reserved', 'setting-up', 'live', 'not-reaching', 'needs-attention', 'suspended', 'deleting'] as const;
export type PodFilter = (typeof POD_FILTERS)[number];
export const POD_SORTS = ['claimed', 'name', 'release'] as const;
export type PodSort = (typeof POD_SORTS)[number];
export const PODS_PAGE = 25;
export type PodQuery = { q: string; state: PodFilter; sort: PodSort; dir: 'asc' | 'desc'; page: number };

const pick = <T extends string>(v: string | undefined, all: readonly T[], fallback: T): T => (all.includes(v as T) ? (v as T) : fallback);

/** The list's query from the URL; anything unknown falls back to every pod, newest first, page 1. */
export function podQuery(raw: { q?: string; state?: string; sort?: string; dir?: string; page?: string }): PodQuery {
  const page = /^[1-9][0-9]{0,5}$/.test(raw.page ?? '') ? Number(raw.page) : 1;
  const sort = pick(raw.sort, POD_SORTS, 'claimed');
  // Release date reads soonest first unless asked otherwise; the others newest / A first.
  const fallbackDir = sort === 'claimed' ? 'desc' : 'asc';
  return { q: cleanSearch(raw.q).toLowerCase(), state: pick(raw.state, POD_FILTERS, 'all'), sort, dir: pick(raw.dir, ['asc', 'desc'] as const, fallbackDir), page };
}

const permanent = sql`coalesce(${pods.dnsError}, '') like ${prefixPattern(PERMANENT_DNS_ERROR)}`;
const notPermanent = sql`not (${permanent})`;
const scanFails = sql`coalesce(${pods.lastScan}->>'reaches', '') = 'false'`;

/** podState as SQL: the pods in one lifecycle state. */
export function stateWhere(key: PodStateKey): SQL {
  switch (key) {
    case 'suspended':
      return eq(pods.status, 'suspended');
    case 'deleting':
      return eq(pods.status, 'deleting');
    case 'needs-attention':
      return and(notInArray(pods.status, ['suspended', 'deleting']), permanent)!;
    case 'reserved':
      return and(eq(pods.status, 'reserved'), notPermanent)!;
    case 'setting-up':
      return and(eq(pods.status, 'pending'), notPermanent)!;
    case 'not-reaching':
      return and(notPermanent, or(eq(pods.status, 'broken'), and(eq(pods.status, 'active'), scanFails)))!;
    case 'live':
      return and(notPermanent, eq(pods.status, 'active'), sql`not (${scanFails})`)!;
  }
}

function whereOf(q: PodQuery): SQL | undefined {
  const parts: SQL[] = [];
  if (q.q) {
    // "@octo" searches owners only; anything else matches the pod name or the owner's login.
    const owner = q.q.startsWith('@');
    const text = owner ? q.q.slice(1) : q.q;
    if (text) parts.push(owner ? ilike(users.login, containsPattern(text)) : or(ilike(pods.name, containsPattern(text)), ilike(users.login, containsPattern(text)))!);
  }
  if (q.state !== 'all') parts.push(stateWhere(q.state));
  return parts.length ? and(...parts) : undefined;
}

function orderOf(q: PodQuery): SQL[] {
  const dir = q.dir === 'asc' ? asc : desc;
  if (q.sort === 'name') return [dir(pods.name)];
  if (q.sort === 'release') {
    // Only reserved pods have a clock; the rest follow, newest claim first.
    return [sql`case when ${pods.status} = 'reserved' then 0 else 1 end`, q.dir === 'asc' ? sql`${pods.reservedUntil} asc nulls last` : sql`${pods.reservedUntil} desc nulls last`, desc(pods.createdAt), desc(pods.id)];
  }
  return [dir(pods.createdAt), dir(pods.id)];
}

export type AdminPodRow = {
  id: number;
  name: string;
  owner: string;
  ownerBanned: boolean;
  host: string | null;
  /** Where the pod points: its CNAME, A addresses or nameservers; null while it isn't pointed. */
  pointsAt: { type: 'CNAME' | 'A' | 'NS'; value: string } | null;
  status: string;
  state: PodState;
  reservedUntil: string | null;
  createdAt: string;
  hasDnsError: boolean;
  /** The latest AI page check said phishing or suspicious. */
  aiFlagged: boolean;
};

export type PodPage = { rows: AdminPodRow[]; total: number; page: number; pageSize: number; counts: Record<PodFilter, number> };

function pointsAt(records: (typeof pods.$inferSelect)['records'], host: string | null): AdminPodRow['pointsAt'] {
  const root = records['@'];
  if (host === null || !root) return null;
  if (root.CNAME) return { type: 'CNAME', value: root.CNAME };
  if (root.A?.length) return { type: 'A', value: root.A.join(', ') };
  if (root.NS?.length) return { type: 'NS', value: root.NS.join(', ') };
  return null;
}

/** How many pods are in each state, from the database status, the error kind and the last scan (podState decides). */
async function stateCounts(deps: Pick<Deps, 'db'>, now: Date): Promise<Record<PodFilter, number>> {
  const rows = await deps.db
    .select({ status: pods.status, perm: sql<boolean>`${permanent}`, fails: sql<boolean>`${scanFails}`, n: count() })
    .from(pods)
    .groupBy(pods.status, sql`2`, sql`3`);
  const counts = Object.fromEntries(POD_FILTERS.map((f) => [f, 0])) as Record<PodFilter, number>;
  for (const r of rows) {
    const key = podState({ status: r.status, dnsError: r.perm ? PERMANENT_DNS_ERROR : null, lastScan: r.fails ? { at: '', safe_browsing: false, resolves: true, reaches: false } : null, reservedUntil: now }, now).key;
    counts[key] += r.n;
    counts.all += r.n;
  }
  return counts;
}

/** One page of pods for the query, with the total that matches and the count per state (for the filter). */
export async function listPodsPage(deps: Pick<Deps, 'db'>, q: PodQuery, now: Date, pageSize = PODS_PAGE): Promise<PodPage> {
  const where = whereOf(q);
  const [rows, [{ n }], counts] = await Promise.all([
    deps.db
      .select({ p: pods, owner: users.login, bannedAt: users.bannedAt })
      .from(pods)
      .innerJoin(users, eq(users.id, pods.userId))
      .where(where)
      .orderBy(...orderOf(q))
      .limit(pageSize)
      .offset((q.page - 1) * pageSize),
    deps.db.select({ n: count() }).from(pods).innerJoin(users, eq(users.id, pods.userId)).where(where),
    stateCounts(deps, now),
  ]);
  return {
    total: n,
    page: q.page,
    pageSize,
    counts,
    rows: rows.map(({ p, owner, bannedAt }) => ({
      id: p.id,
      name: p.name,
      owner,
      ownerBanned: bannedAt !== null,
      host: p.host,
      pointsAt: pointsAt(p.records, p.host),
      status: p.status,
      state: podState(p, now),
      reservedUntil: p.reservedUntil ? p.reservedUntil.toISOString() : null,
      createdAt: p.createdAt.toISOString(),
      hasDnsError: p.dnsError !== null,
      aiFlagged: aiFlagged(p.aiCheck),
    })),
  };
}
