import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { auditLog, pods, type AiCheck, type LastScan } from '@/db/schema';
import { notifyAdmin, notifyUser } from '@/lib/mail/notify';
import { adminAiFlag, podNotReaching } from '@/lib/mail/templates';
import { flaggedVerdict } from '@/lib/security/ai-flag';
import { aiClientFromEnv, checkPodPage, type AiClient } from '@/lib/security/ai-page-check';
import { resolves, resolvesDelegated } from '@/lib/net/doh';
import { probe } from '@/lib/net/reach';
import type { Deps } from '@/lib/pods/service';
import { clockOf, DAY_MS, daysBefore, healthAlertEmail, inChunks, logFailure, timeLeft, type PodRow, type TimeBudget } from './common';
import { releasePod, suspendForSafeBrowsing } from './release';

export const SCAN_BATCH = 25;
export const SCAN_PARALLEL = 8;
export const RESCAN_AFTER_DAYS = 6;
export const FIRST_WEEK_DAYS = 7;
export const FIRST_WEEK_RESCAN_HOURS = 20;
export const DANGLING_DAYS = 14;
const HEAD_TIMEOUT_MS = 5000;
const DEFAULT_BUDGET_MS = 30_000;
const ZONE = 'podu.dev';
export const AI_CHECKS_PER_RUN = 6;
const AI_MIN_LEFT_MS = 20_000;
export const AI_DEADLINE_MARGIN_MS = 5_000;
const SCANNABLE = ['active', 'broken'];

export type ScanOptions = TimeBudget & {
  fetch?: typeof fetch;
  ai?: AiClient | null;
};
type Outcome = 'healthy' | 'recovered' | 'broken' | 'notified' | 'released' | 'deferred' | 'suspended' | 'skipped' | 'failed';
export type ScanSummary = { ok: true; scanned: number } & Record<Exclude<Outcome, 'notified'>, number> & {
  notified: number;
  aiChecked: number;
  aiFlagged: number;
  aiSkipped: number;
};

type AiRun = { client: AiClient | null; left: number; msLeft: () => number; checked: number; flagged: number; skipped: number };

const reaches = async (host: string, f: typeof fetch): Promise<boolean> => (await probe(host, f, HEAD_TIMEOUT_MS)).reaches;

async function flaggedTarget(deps: Deps, candidates: string[]): Promise<string | null> {
  const check = deps.isUnsafeTarget;
  if (!check) return null;
  const hits = await Promise.all(candidates.map((c) => check(c)));
  const i = hits.findIndex(Boolean);
  return i === -1 ? null : candidates[i];
}

const hoursBefore = (now: Date, hours: number) => new Date(now.getTime() - hours * 3_600_000);

export const firstWeek = (now: Date) =>
  sql`greatest(${pods.pointedAt}, ${pods.retargetedAt}) > ${daysBefore(now, FIRST_WEEK_DAYS).toISOString()}::timestamptz`;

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

const HOUR_MS = 3_600_000;
const latest = (...ds: (Date | null)[]) => Math.max(...ds.map((d) => d?.getTime() ?? -Infinity));

export function aiEligible(pod: Pick<PodRow, 'pointedAt' | 'retargetedAt' | 'aiCheck'>, now: Date): boolean {
  const start = latest(pod.pointedAt, pod.retargetedAt);
  if (!(start > now.getTime() - FIRST_WEEK_DAYS * DAY_MS)) return false;
  const c = pod.aiCheck;
  if (!c) return true;
  const at = Date.parse(c.at);
  return !(at >= now.getTime() - FIRST_WEEK_RESCAN_HOURS * HOUR_MS) || (pod.retargetedAt !== null && pod.retargetedAt.getTime() > at);
}

async function aiCheckPod(deps: Deps, pod: PodRow, f: typeof fetch, ai: AiRun, now: Date): Promise<void> {
  if (!ai.client || ai.left <= 0 || ai.msLeft() < AI_MIN_LEFT_MS) {
    ai.skipped++;
    return;
  }
  ai.left--;
  const deadline = AbortSignal.timeout(Math.max(0, ai.msLeft() - AI_DEADLINE_MARGIN_MS));
  let check: AiCheck | null;
  try {
    check = await checkPodPage({ db: deps.db, now: deps.now, fetch: f, ai: ai.client, deadline }, pod.name);
  } catch (e) {
    logFailure('AI page check failed for one pod', e);
    check = null;
  }
  if (!check) {
    ai.skipped++;
    return;
  }
  ai.checked++;
  const prev = pod.aiCheck;
  const retargeted = prev !== null && pod.retargetedAt !== null && pod.retargetedAt.getTime() > Date.parse(prev.at);
  const carried = prev?.flaggedAt && !retargeted && prev.verdict !== 'clean' ? prev.flaggedAt : undefined;
  const flagged = flaggedVerdict(check);
  if (flagged) ai.flagged++;
  const isNew = flagged && !carried;
  const flaggedAt = isNew ? now.toISOString() : check.verdict === 'clean' ? undefined : carried;
  const stored: AiCheck = { ...check, ...(flaggedAt ? { flaggedAt } : {}) };
  const unflagged = isNew && !retargeted ? sql`(${pods.aiCheck} is null or ${pods.aiCheck}->>'flaggedAt' is null)` : undefined;
  const [row] = await deps.db.update(pods).set({ aiCheck: stored }).where(and(scannable(pod.id), unflagged)).returning({ id: pods.id });
  if (!row || !isNew) return;
  await deps.db.insert(auditLog).values({ userId: null, actor: 'system', action: 'pod.ai_flagged', podName: pod.name, before: null, after: { verdict: check.verdict, reason: check.reason, ...(check.brand ? { brand: check.brand } : {}), url: check.url }, createdAt: now });
  await notifyAdmin(deps, adminAiFlag(pod.name, stored));
}

async function scanPod(deps: Deps, pod: PodRow, f: typeof fetch, ai: AiRun): Promise<Outcome> {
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
  if (!(lastScan.resolves && lastScan.reaches)) return recordFailure(deps, pod, lastScan, now);
  const outcome = await recordHealthy(deps, pod, lastScan, now);
  if (outcome !== 'skipped' && aiEligible(pod, now)) await aiCheckPod(deps, pod, f, ai, now);
  return outcome;
}

async function scanSafely(deps: Deps, pod: PodRow, f: typeof fetch, ai: AiRun): Promise<Outcome> {
  try {
    return await scanPod(deps, pod, f, ai);
  } catch (e) {
    logFailure('Scan failed for one pod', e);
    return 'failed';
  }
}

export async function runScan(deps: Deps, opts: ScanOptions = {}): Promise<ScanSummary> {
  const f = opts.fetch ?? fetch;
  const inTime = timeLeft(opts, DEFAULT_BUDGET_MS);
  const now = clockOf(deps);
  const started = Date.now();
  const elapsed = opts.elapsedMs ?? (() => Date.now() - started);
  const budget = opts.budgetMs ?? DEFAULT_BUDGET_MS;
  const client = opts.ai === undefined ? aiClientFromEnv() : opts.ai;
  const ai: AiRun = { client, left: AI_CHECKS_PER_RUN, msLeft: () => budget - elapsed(), checked: 0, flagged: 0, skipped: 0 };
  const lastAt = sql`(${pods.lastScan}->>'at')`;
  const retargetedSince = sql`(${pods.retargetedAt} is not null and ${pods.retargetedAt} > (${lastAt})::timestamptz)`;
  const due = or(
    isNull(pods.lastScan),
    sql`${lastAt} is null`,
    sql`${lastAt} < ${daysBefore(now, RESCAN_AFTER_DAYS).toISOString()}`,
    and(firstWeek(now), sql`${lastAt} < ${hoursBefore(now, FIRST_WEEK_RESCAN_HOURS).toISOString()}`),
    retargetedSince,
  );
  const batch = await deps.db
    .select()
    .from(pods)
    .where(and(inArray(pods.status, SCANNABLE), due))
    .orderBy(sql`${lastAt} is not null`, sql`case when ${retargetedSince} then 0 else 1 end`, sql`${lastAt} asc`, asc(pods.id))
    .limit(SCAN_BATCH);
  if (!client && batch.some((p) => aiEligible(p, now))) console.error('AI page check is off (no key): new pods were only scanned');
  const outcomes = await inChunks(batch, SCAN_PARALLEL, (p) => scanSafely(deps, p, f, ai), inTime);
  const summary: ScanSummary = {
    ok: true, scanned: outcomes.length, healthy: 0, recovered: 0, broken: 0, notified: 0, released: 0, deferred: 0, suspended: 0, skipped: 0, failed: 0,
    aiChecked: ai.checked, aiFlagged: ai.flagged, aiSkipped: ai.skipped,
  };
  for (const o of outcomes) summary[o]++;
  summary.broken += summary.notified;
  return summary;
}
