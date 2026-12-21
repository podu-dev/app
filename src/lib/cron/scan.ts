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

/** Pods per run, scanned this many at a time; a pod is due again after RESCAN_AFTER_DAYS; DANGLING_DAYS unresolved before release. */
export const SCAN_BATCH = 25;
export const SCAN_PARALLEL = 8;
export const RESCAN_AFTER_DAYS = 6;
/**
 * A pod's first week runs from its first pointing or its latest retarget (pointed_at, retargeted_at). In that week it
 * is due again after FIRST_WEEK_RESCAN_HOURS: 20, not 24, so the 30-minute scan cadence never drifts past a day.
 */
export const FIRST_WEEK_DAYS = 7;
export const FIRST_WEEK_RESCAN_HOURS = 20;
export const DANGLING_DAYS = 14;
const HEAD_TIMEOUT_MS = 5000;
/** No new group of 8 starts after this much of the run (each group takes at most ~10 s; Vercel stops at 60 s). */
const DEFAULT_BUDGET_MS = 30_000;
const ZONE = 'podu.dev';
/** AI page checks per scan run, and the run time that must be left to start one. */
export const AI_CHECKS_PER_RUN = 6;
const AI_MIN_LEFT_MS = 20_000;
/** An AI check must end this long before the run's time is up (its deadline: the time left minus this). */
export const AI_DEADLINE_MARGIN_MS = 5_000;
const SCANNABLE = ['active', 'broken'];

export type ScanOptions = TimeBudget & {
  /** DoH, HEAD and page requests (tests inject a fake network). */
  fetch?: typeof fetch;
  /** The AI page check client; undefined builds one from the environment, null turns the check off. */
  ai?: AiClient | null;
};
type Outcome = 'healthy' | 'recovered' | 'broken' | 'notified' | 'released' | 'deferred' | 'suspended' | 'skipped' | 'failed';
export type ScanSummary = { ok: true; scanned: number } & Record<Exclude<Outcome, 'notified'>, number> & {
  notified: number;
  /** AI page checks: results stored, of which flagged (phishing or suspicious), and eligible pods not checked this run. */
  aiChecked: number;
  aiFlagged: number;
  aiSkipped: number;
};

/** One run's AI check state: the client, the checks left, the time left and the counts. */
type AiRun = { client: AiClient | null; left: number; msLeft: () => number; checked: number; flagged: number; skipped: number };

/** Any HTTP answer within 5 s counts, redirects not followed; https first, then http (src/lib/net/reach.ts). */
const reaches = async (host: string, f: typeof fetch): Promise<boolean> => (await probe(host, f, HEAD_TIMEOUT_MS)).reaches;

/** The first flagged value among the pod's targets (CNAME or A values) and its own address, or null. */
async function flaggedTarget(deps: Deps, candidates: string[]): Promise<string | null> {
  const check = deps.isUnsafeTarget;
  if (!check) return null;
  const hits = await Promise.all(candidates.map((c) => check(c)));
  const i = hits.findIndex(Boolean);
  return i === -1 ? null : candidates[i];
}

const hoursBefore = (now: Date, hours: number) => new Date(now.getTime() - hours * 3_600_000);

/** In its first week: pointed or retargeted (the later of the two) less than FIRST_WEEK_DAYS ago. */
export const firstWeek = (now: Date) =>
  sql`greatest(${pods.pointedAt}, ${pods.retargetedAt}) > ${daysBefore(now, FIRST_WEEK_DAYS).toISOString()}::timestamptz`;

// Only an active or broken pod is written: a takedown, delete or owner edit that happened meanwhile wins.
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
    // `first` must still hold, so two overlapping runs can't both send the first-failure mail.
    .where(and(scannable(pod.id), first ? isNull(pods.brokenSince) : isNotNull(pods.brokenSince)))
    .returning({ unresolvedSince: pods.unresolvedSince });
  if (!row) return 'skipped';
  if (row.unresolvedSince && row.unresolvedSince.getTime() <= daysBefore(now, DANGLING_DAYS).getTime()) {
    const released = await releasePod(deps, { ...pod, status: 'broken' }, 'dangling');
    if (released !== 'skipped') return released;
  }
  if (!first) return 'broken';
  // A health alert: only for owners who keep them on (Account and data). The pod is marked broken either way.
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

/**
 * Due for an AI page check: in its first week, and never checked, checked over 20 hours ago, or retargeted since the
 * last check.
 */
export function aiEligible(pod: Pick<PodRow, 'pointedAt' | 'retargetedAt' | 'aiCheck'>, now: Date): boolean {
  const start = latest(pod.pointedAt, pod.retargetedAt);
  if (!(start > now.getTime() - FIRST_WEEK_DAYS * DAY_MS)) return false;
  const c = pod.aiCheck;
  if (!c) return true;
  const at = Date.parse(c.at);
  return !(at >= now.getTime() - FIRST_WEEK_RESCAN_HOURS * HOUR_MS) || (pod.retargetedAt !== null && pod.retargetedAt.getTime() > at);
}

/**
 * Runs the AI page check on a healthy pod in its first week, within the run's limits, and stores the result. It only
 * flags: a new flag (none before, the last result was clean, or the pod was retargeted since) is audit-logged and mailed
 * to the admin once; the same flag later mails nothing. It never suspends, changes DNS or mails the owner. A failing
 * check is logged by class and counted as skipped: the health result already stands.
 */
async function aiCheckPod(deps: Deps, pod: PodRow, f: typeof fetch, ai: AiRun, now: Date): Promise<void> {
  // Claimed before the first await, so parallel pods never take more than the run allows.
  if (!ai.client || ai.left <= 0 || ai.msLeft() < AI_MIN_LEFT_MS) {
    ai.skipped++;
    return;
  }
  ai.left--;
  // Page reads and the model call stop at the deadline, so one slow check never pushes the run past its time.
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
  // A flag stays on record while the result is flagged or unreadable; a clean result clears it.
  const flaggedAt = isNew ? now.toISOString() : check.verdict === 'clean' ? undefined : carried;
  const stored: AiCheck = { ...check, ...(flaggedAt ? { flaggedAt } : {}) };
  // A new flag is written only if no flag landed meanwhile, so it is mailed once.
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
    // One pod's failure must not stop the others; the pod is picked again on the next run.
    logFailure('Scan failed for one pod', e);
    return 'failed';
  }
}

/**
 * Scans up to 25 due active or broken pods, 8 at a time. Due: never scanned, last scanned over 6 days ago, retargeted
 * since the last scan, or in the first week and last scanned over 20 hours ago. Never-scanned pods go first, then
 * retargeted ones, then the oldest last scan. A Safe Browsing match suspends; a failure marks the pod broken (the
 * owner is mailed on the first one); 14 days unresolved releases it (dangling); both checks passing recovers it. A healthy pod in
 * its first week also gets the AI page check (at most 6 per run, only with 20 s of the run left), which only flags for
 * the admin. Returns counts only.
 */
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
  // ISO-8601 UTC strings (toISOString) sort as text in time order; the retarget compares as a timestamp.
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
  // A first failure is a broken pod too.
  summary.broken += summary.notified;
  return summary;
}
