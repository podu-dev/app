import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { pods, type LastScan } from '@/db/schema';
import { notifyUser } from '@/lib/mail/notify';
import { podNotReaching } from '@/lib/mail/templates';
import { resolves, resolvesDelegated } from '@/lib/net/doh';
import { probe } from '@/lib/net/reach';
import type { Deps } from '@/lib/pods/service';
import { clockOf, daysBefore, healthAlertEmail, inChunks, logFailure, timeLeft, type PodRow, type TimeBudget } from './common';
import { releasePod, suspendForSafeBrowsing } from './release';

export const SCAN_BATCH = 25;
export const SCAN_PARALLEL = 8;
export const RESCAN_AFTER_DAYS = 6;
export const DANGLING_DAYS = 14;
const HEAD_TIMEOUT_MS = 5000;
const DEFAULT_BUDGET_MS = 30_000;
const ZONE = 'podu.dev';
const SCANNABLE = ['active', 'broken'];

export type ScanOptions = TimeBudget & {
  fetch?: typeof fetch;
};
type Outcome = 'healthy' | 'recovered' | 'broken' | 'notified' | 'released' | 'deferred' | 'suspended' | 'skipped' | 'failed';
export type ScanSummary = { ok: true; scanned: number } & Record<Exclude<Outcome, 'notified'>, number> & { notified: number };

const reaches = async (host: string, f: typeof fetch): Promise<boolean> => (await probe(host, f, HEAD_TIMEOUT_MS)).reaches;

async function flaggedTarget(deps: Deps, candidates: string[]): Promise<string | null> {
  const check = deps.isUnsafeTarget;
  if (!check) return null;
  const hits = await Promise.all(candidates.map((c) => check(c)));
  const i = hits.findIndex(Boolean);
  return i === -1 ? null : candidates[i];
}

const scannable = (id: number) => and(eq(pods.id, id), inArray(pods.status, SCANNABLE));

async function recordFailure(deps: Deps, pod: PodRow, lastScan: LastScan, now: Date): Promise<Outcome> {
  const first = pod.brokenSince === null;
  const at = sql`${now.toISOString()}::timestamptz`;
  const [row] = await deps.db
    .update(pods)
    .set({
      status: 'broken',
      brokenSince: sql`coalesce(${pods.brokenSince}, ${at})`,
      unresolvedSince: lastScan.resolves ? null : sql`coalesce(${pods.unresolvedSince}, ${at})`,
      lastScan,
      updatedAt: now,
    })
    .where(and(scannable(pod.id), first ? isNull(pods.brokenSince) : isNotNull(pods.brokenSince)))
    .returning({ unresolvedSince: pods.unresolvedSince });
  if (!row) return 'skipped';
  if (row.unresolvedSince && row.unresolvedSince.getTime() <= daysBefore(now, DANGLING_DAYS).getTime()) {
    const released = await releasePod(deps, { ...pod, status: 'broken' }, 'dangling');
    if (released !== 'skipped') return released;
  }
  if (!first) return 'broken';
  const to = await healthAlertEmail(deps, pod.userId);
  if (!to) return 'broken';
  await notifyUser(deps, to, podNotReaching(pod.name, now));
  return 'notified';
}

async function recordHealthy(deps: Deps, pod: PodRow, lastScan: LastScan, now: Date): Promise<Outcome> {
  const [row] = await deps.db
    .update(pods)
    .set({ status: 'active', brokenSince: null, unresolvedSince: null, inactiveWarnedAt: null, lastScan, updatedAt: now })
    .where(scannable(pod.id))
    .returning({ id: pods.id });
  if (!row) return 'skipped';
  return pod.status === 'broken' ? 'recovered' : 'healthy';
}

async function scanPod(deps: Deps, pod: PodRow, f: typeof fetch): Promise<Outcome> {
  const now = clockOf(deps);
  const host = `${pod.name}.${ZONE}`;
  const at = pod.records['@'] ?? {};
  const delegated = Boolean(at.NS?.length);
  const targets = at.CNAME ? [at.CNAME] : (at.A ?? []);
  const [resolved, reached, flagged] = await Promise.all([
    delegated ? resolvesDelegated(host, f) : resolves(host, f),
    delegated ? Promise.resolve(null) : reaches(host, f),
    flaggedTarget(deps, [...targets, host]),
  ]);
  const lastScan: LastScan = { at: now.toISOString(), safe_browsing: flagged !== null, resolves: resolved, reaches: reached ?? resolved };
  if (flagged !== null) return (await suspendForSafeBrowsing(deps, pod, flagged, lastScan)) ? 'suspended' : 'skipped';
  return lastScan.resolves && lastScan.reaches ? recordHealthy(deps, pod, lastScan, now) : recordFailure(deps, pod, lastScan, now);
}

async function scanSafely(deps: Deps, pod: PodRow, f: typeof fetch): Promise<Outcome> {
  try {
    return await scanPod(deps, pod, f);
  } catch (e) {
    logFailure('Scan failed for one pod', e);
    return 'failed';
  }
}

export async function runScan(deps: Deps, opts: ScanOptions = {}): Promise<ScanSummary> {
  const f = opts.fetch ?? fetch;
  const inTime = timeLeft(opts, DEFAULT_BUDGET_MS);
  const now = clockOf(deps);
  const lastAt = sql`(${pods.lastScan}->>'at')`;
  const due = or(isNull(pods.lastScan), sql`${lastAt} is null`, sql`${lastAt} < ${daysBefore(now, RESCAN_AFTER_DAYS).toISOString()}`);
  const batch = await deps.db
    .select()
    .from(pods)
    .where(and(inArray(pods.status, SCANNABLE), due))
    .orderBy(sql`${lastAt} asc nulls first`, asc(pods.id))
    .limit(SCAN_BATCH);
  const outcomes = await inChunks(batch, SCAN_PARALLEL, (p) => scanSafely(deps, p, f), inTime);
  const summary: ScanSummary = { ok: true, scanned: outcomes.length, healthy: 0, recovered: 0, broken: 0, notified: 0, released: 0, deferred: 0, suspended: 0, skipped: 0, failed: 0 };
  for (const o of outcomes) summary[o]++;
  summary.broken += summary.notified;
  return summary;
}
