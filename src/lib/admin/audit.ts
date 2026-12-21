import { and, count, desc, eq, gte, inArray, lt, sql, type SQL } from 'drizzle-orm';
import { auditLog, users } from '@/db/schema';
import { NAME_RE } from '@/lib/pods/policy';
import type { Deps } from '@/lib/pods/service';
import { AUDIT_GROUPS, groupOf, type AuditGroupId } from './audit-text';
import { cleanSearch } from '@/lib/text';

/**
 * Admin › Audit log: newest first, filtered by actor, kind of action, pod and a date range, in bounded
 * pages. Rows go out with their raw before/after only for the plain-words text (audit-text.ts); the page never prints
 * the JSON.
 */

export const AUDIT_PAGE = 50;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

export type AuditRow = {
  id: number;
  at: string;
  actor: string;
  userId: number | null;
  action: string;
  podName: string | null;
  before: unknown;
  after: unknown;
};

export type AuditQuery = {
  /** '@login', 'system' or 'self' (a bare login reads as '@login'); '' = anyone. */
  actor: string;
  group: AuditGroupId | 'all';
  pod: string;
  /** YYYY-MM-DD (UTC), inclusive; '' = open. */
  from: string;
  to: string;
  page: number;
};

/** A real calendar date as YYYY-MM-DD, or ''. */
const day = (v: string | undefined): string => {
  const t = (v ?? '').trim();
  if (!DATE_RE.test(t)) return '';
  const d = new Date(`${t}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === t ? t : '';
};

/** 'alice' and '@alice' both mean the user; 'system' and 'self' stay as they are. */
const actorKey = (a: string) => {
  const t = cleanSearch(a, 40).toLowerCase();
  if (!t) return '';
  return t === 'system' || t === 'self' || t.startsWith('@') ? t : '@' + t;
};

/** The log's query from the URL; anything unknown is dropped (no filter), page 1. */
export function auditQuery(raw: { actor?: string; group?: string; pod?: string; from?: string; to?: string; page?: string }): AuditQuery {
  const page = /^[1-9][0-9]{0,5}$/.test(raw.page ?? '') ? Number(raw.page) : 1;
  const group = AUDIT_GROUPS.some((g) => g.id === raw.group) ? (raw.group as AuditGroupId) : 'all';
  const pod = cleanSearch(raw.pod).toLowerCase();
  return { actor: actorKey(raw.actor ?? ''), group, pod: NAME_RE.test(pod) ? pod : '', from: day(raw.from), to: day(raw.to), page };
}

function whereOf(q: AuditQuery): SQL | undefined {
  const parts: SQL[] = [];
  // Actors keep the GitHub login's case ('@OctoCat'); the query is lowercased, so compare lowercased.
  if (q.actor) parts.push(sql`lower(${auditLog.actor}) = ${q.actor}`);
  if (q.group !== 'all') parts.push(inArray(auditLog.action, [...groupOf(q.group).actions]));
  if (q.pod) parts.push(eq(auditLog.podName, q.pod));
  if (q.from) parts.push(gte(auditLog.createdAt, new Date(`${q.from}T00:00:00Z`)));
  if (q.to) parts.push(lt(auditLog.createdAt, new Date(new Date(`${q.to}T00:00:00Z`).getTime() + DAY_MS)));
  return parts.length ? and(...parts) : undefined;
}

export type AuditPage = {
  rows: AuditRow[];
  total: number;
  page: number;
  pageSize: number;
  /** Logins of the users named in the rows' after.user (ban, unban, limits), by id; a deleted user is missing. */
  logins: Map<number, string>;
};

const userIdOf = (v: unknown): number | null => {
  const u = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>).user : null;
  return typeof u === 'number' && Number.isSafeInteger(u) ? u : null;
};

/** One page of the log, newest first. */
export async function listAuditPage(deps: Pick<Deps, 'db'>, q: AuditQuery, pageSize = AUDIT_PAGE): Promise<AuditPage> {
  const where = whereOf(q);
  const [rows, [{ n }]] = await Promise.all([
    deps.db
      .select()
      .from(auditLog)
      .where(where)
      .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
      .limit(pageSize)
      .offset((q.page - 1) * pageSize),
    deps.db.select({ n: count() }).from(auditLog).where(where),
  ]);
  const ids = [...new Set(rows.map((r) => userIdOf(r.after) ?? userIdOf(r.before)).filter((x): x is number => x !== null))];
  const named = ids.length ? await deps.db.select({ id: users.id, login: users.login }).from(users).where(inArray(users.id, ids)) : [];
  return {
    total: n,
    page: q.page,
    pageSize,
    logins: new Map(named.map((u) => [u.id, u.login])),
    rows: rows.map((r) => ({ id: r.id, at: r.createdAt.toISOString(), actor: r.actor, userId: r.userId, action: r.action, podName: r.podName, before: r.before, after: r.after })),
  };
}

/** The newest audit rows for one pod name (every lifetime of the name), for the admin pod page. */
export async function podAudit(deps: Pick<Deps, 'db'>, podName: string, limit = 20): Promise<AuditRow[]> {
  const rows = await deps.db.select().from(auditLog).where(eq(auditLog.podName, podName)).orderBy(desc(auditLog.createdAt), desc(auditLog.id)).limit(limit);
  return rows.map((r) => ({ id: r.id, at: r.createdAt.toISOString(), actor: r.actor, userId: r.userId, action: r.action, podName: r.podName, before: r.before, after: r.after }));
}
