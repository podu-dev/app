import { and, asc, count, eq, isNotNull, isNull, like, notLike, or, sql, type SQL } from 'drizzle-orm';
import { auditLog, dnsRecords, pods, sharedTxt } from '@/db/schema';
import { DbJournal, type DnsJournal } from '@/lib/dns/journal';
import { planSync, type DesiredPod } from '@/lib/dns/plan';
import { SpaceshipDnsProvider } from '@/lib/dns/spaceship';
import { DnsError } from '@/lib/dns/types';
import { drainOutbox, type DeskSummary, type DrainOptions } from '@/lib/desk/outbox';
import { notifyAdmin } from '@/lib/mail/notify';
import { adminSyncCap } from '@/lib/mail/templates';
import { toRecordSets } from '@/lib/pods/records';
import { expireSharedTxt, removePodSharedTxt, sharedLabels, sharedLabelsBehind, syncSharedTxt } from '@/lib/pods/shared-sync';
import { announceLive, applyDns, dnsErrorText, LOCKED, PERMANENT_DNS_ERROR, settle, settleFirst, type Deps } from '@/lib/pods/service';
import { clockOf, logFailure, timeLeft, type PodRow, type TimeBudget } from './common';

/** Per run, at most this many pending and this many deleting pods. */
export const SYNC_BATCH = 25;
export const DEFAULT_SYNC_BUDGET = 90;
/** Drift runs in the first minutes of each hour (the route runs every 5 minutes), or on `?drift=1`. */
const DRIFT_MINUTES = 5;
/** No new pod starts after this long (each provider call may take 8 s; Vercel stops the function at 60 s). */
const SYNC_TIME_MS = 35_000;

export type SyncOptions = TimeBudget & {
  /** Run the journal drift planner. */
  drift?: boolean;
  /** Provider requests this run may make; default SYNC_REQUEST_BUDGET or 90. */
  budget?: number;
  /** The journal the drift reads; default the database journal. */
  journal?: DnsJournal;
  /** Podu Desk outbox slice (default 10 s, 25 rows; its own clock, not the DNS budget). */
  desk?: DrainOptions;
};
type DriftCounts = { capped: false; deleted: number; dropped: number; reapplied: number; reapplyFailed: number; foreign: number };
type DriftCapped = { capped: true; deletes: number; drops: number; foreign: number };
export type SyncSummary = {
  ok: true;
  db: 'ok';
  budget: number;
  requests: number;
  budgetReached: boolean;
  timeUp: boolean;
  /** permanent: pending pods left alone because the provider refused them for good (admin Re-sync retries them). */
  pending: { tried: number; active: number; failed: number; skipped: number; permanent: number };
  /** Reserved pods whose last TXT write failed (dns_error set, not permanent): re-applied, still reserved. */
  reserved: { tried: number; done: number; failed: number };
  deleting: { tried: number; done: number; failed: number };
  drift: 'not-due' | 'skipped' | 'budget' | 'error' | DriftCounts | DriftCapped;
  /**
   * Shared verification sets (`_vercel`): rows removed (expired or pod gone), labels re-written, failed, held by another
   * writer (busy), left for the budget (skipped).
   */
  shared: SharedCounts;
  /** Podu Desk deliveries this run (src/lib/desk/outbox.ts), or 'error' when the outbox could not be read. */
  desk: DeskSummary | 'error';
};
type SharedCounts = { removed: number; synced: number; failed: number; busy: number; skipped: number };

/** SYNC_REQUEST_BUDGET when it is a positive integer, else the default (90). */
export function syncBudgetFromEnv(): number {
  const raw = process.env.SYNC_REQUEST_BUDGET?.trim() ?? '';
  return /^[1-9][0-9]{0,5}$/.test(raw) ? Number(raw) : DEFAULT_SYNC_BUDGET;
}

export function driftDue(url: URL, now: Date): boolean {
  return url.searchParams.get('drift') === '1' || now.getUTCMinutes() < DRIFT_MINUTES;
}

/**
 * Requests made since the run started (only a Spaceship provider counts them; the instance and its counter live
 * across runs) and the run's time budget. `left()` is false once either is spent, and remembers which.
 */
function requestMeter(deps: Deps, budget: number, opts: TimeBudget) {
  const counter = deps.dns instanceof SpaceshipDnsProvider ? deps.dns : null;
  const start = counter?.requestCount ?? 0;
  const used = () => (counter ? counter.requestCount - start : 0);
  const inTime = timeLeft(opts, SYNC_TIME_MS);
  const state = { budgetReached: false, timeUp: false };
  const left = () => {
    if (used() >= budget) state.budgetReached = true;
    else if (!inTime()) state.timeUp = true;
    else return true;
    return false;
  };
  return { used, left, state };
}
type Meter = ReturnType<typeof requestMeter>;

// The records this run read: a retry settles only if the owner hasn't changed them since (jsonb compares by value).
const unchanged = (p: Pick<PodRow, 'records'>) => sql`${pods.records} = ${JSON.stringify(p.records)}::jsonb`;

async function statusOf(deps: Deps, id: number): Promise<string | undefined> {
  const [p] = await deps.db.select({ status: pods.status }).from(pods).where(eq(pods.id, id));
  return p?.status;
}

/** A pod suspended while we applied its records must not keep them: remove them again (best effort; drift retries). */
async function undoIfSuspended(deps: Deps, id: number) {
  if ((await statusOf(deps, id)) !== 'suspended') return;
  try {
    await deps.dns.deletePod(id);
  } catch (e) {
    if (!(e instanceof DnsError)) throw e;
    logFailure('Sync: DNS removal for a suspended pod failed, left for drift', e);
  }
}

/**
 * The batch is read up front and each provider call may take seconds, so just before applying a pod the retry checks
 * that it still holds what was read (its retry condition and the same records). An owner's edit that landed meanwhile
 * owns the pod: the stale records are never applied over it.
 */
async function stillDue(deps: Deps, p: Pick<PodRow, 'id' | 'records'>, due: SQL | undefined): Promise<boolean> {
  const [row] = await deps.db.select({ id: pods.id }).from(pods).where(and(eq(pods.id, p.id), due, unchanged(p)));
  return !!row;
}

/**
 * A retry's apply lost to a change made during its provider call (its guarded write matched nothing), so DNS may hold
 * the stale records over the owner's newer ones. Apply the pod's current records again, or remove them when the pod
 * is gone, suspended or being deleted. Best effort: a DnsError is logged and left for the next run or the drift.
 */
async function repairAfterRace(deps: Deps, id: number) {
  const [cur] = await deps.db.select({ name: pods.name, records: pods.records, status: pods.status }).from(pods).where(eq(pods.id, id));
  try {
    if (!cur || LOCKED.includes(cur.status)) await deps.dns.deletePod(id);
    else await deps.dns.applyPod(id, cur.name, toRecordSets(cur.name, cur.records));
  } catch (e) {
    if (!(e instanceof DnsError)) throw e;
    logFailure('Sync: DNS repair after an owner change during a retry failed, left for the next run', e);
  }
}

const PERMANENT_LIKE = PERMANENT_DNS_ERROR + '%';
/** A pending or reserved pod whose last apply the provider refused for good: the sync does not retry it (it would only fail again). */
const isPermanent = (dnsError: string | null) => dnsError?.startsWith(PERMANENT_DNS_ERROR) ?? false;

async function retryPending(deps: Deps, meter: Meter) {
  const [{ permanent }] = await deps.db.select({ permanent: count() }).from(pods).where(and(eq(pods.status, 'pending'), like(pods.dnsError, PERMANENT_LIKE)));
  const out = { tried: 0, active: 0, failed: 0, skipped: 0, permanent };
  const retryable = or(isNull(pods.dnsError), notLike(pods.dnsError, PERMANENT_LIKE));
  const due = and(eq(pods.status, 'pending'), retryable);
  const rows = await deps.db.select().from(pods).where(due).orderBy(asc(pods.updatedAt), asc(pods.id)).limit(SYNC_BATCH);
  for (const p of rows) {
    if (!meter.left()) break;
    if (!(await stillDue(deps, p, due))) continue;
    out.tried++;
    const outcome = await applyDns(deps, p.id, p.name, p.records);
    // A pod that was never live before gets the "pod live" mail, once.
    const { status: settled, first } = await settleFirst(deps, p.id, outcome, unchanged(p));
    if (first) await announceLive(deps, p.id);
    if (settled === 'active') out.active++;
    else if (settled === 'pending') out.failed++;
    else {
      out.skipped++;
      // Changed during the apply (an owner's edit, a takedown, a delete): DNS must not keep what this retry wrote, nor
      // lack what the owner wrote (a failed stale apply may have removed it before failing).
      await repairAfterRace(deps, p.id);
    }
  }
  return out;
}

/**
 * A reserved pod is touched only when its last write did not finish (dns_error, not a permanent refusal): its `_x` TXT
 * records (or their removal) are applied again through the journal path. It stays reserved; dns_synced_at stays unset.
 * A reserved pod without dns_error has nothing waiting and costs no provider call.
 */
async function retryReserved(deps: Deps, meter: Meter) {
  const out = { tried: 0, done: 0, failed: 0 };
  const retryable = and(eq(pods.status, 'reserved'), isNotNull(pods.dnsError), notLike(pods.dnsError, PERMANENT_LIKE));
  const rows = await deps.db.select().from(pods).where(retryable).orderBy(asc(pods.updatedAt), asc(pods.id)).limit(SYNC_BATCH);
  for (const p of rows) {
    if (!meter.left()) break;
    if (!(await stillDue(deps, p, retryable))) continue;
    out.tried++;
    const outcome = await applyDns(deps, p.id, p.name, p.records);
    const same = and(eq(pods.id, p.id), eq(pods.status, 'reserved'), unchanged(p));
    const saved = await deps.db.update(pods).set({ dnsError: outcome === 'ok' ? null : dnsErrorText(outcome) }).where(same).returning({ id: pods.id });
    if (outcome === 'ok') out.done++;
    else out.failed++;
    // Changed during the apply (pointed, edited, taken down, deleted): DNS must not keep what this retry wrote, nor
    // lack what the owner wrote (a failed stale apply may have removed it before failing).
    if (!saved.length) await repairAfterRace(deps, p.id);
    // Same rule as the pending retry: a pod suspended right after the write must not keep the records.
    else if (outcome === 'ok') await undoIfSuspended(deps, p.id);
  }
  return out;
}

async function finishDeleting(deps: Deps, meter: Meter) {
  const out = { tried: 0, done: 0, failed: 0 };
  const now = clockOf(deps);
  const isDeleting = (id: number) => and(eq(pods.id, id), eq(pods.status, 'deleting'));
  const rows = await deps.db.select({ id: pods.id }).from(pods).where(eq(pods.status, 'deleting')).orderBy(asc(pods.updatedAt), asc(pods.id)).limit(SYNC_BATCH);
  for (const p of rows) {
    if (!meter.left()) break;
    out.tried++;
    await removePodSharedTxt(deps, p.id);
    try {
      await deps.dns.deletePod(p.id);
    } catch (e) {
      if (!(e instanceof DnsError)) throw e;
      await deps.db.update(pods).set({ dnsError: e.message, updatedAt: now }).where(isDeleting(p.id));
      out.failed++;
      continue;
    }
    await deps.db.delete(pods).where(isDeleting(p.id));
    out.done++;
  }
  return out;
}

async function reapplyPod(deps: Deps, p: Pick<PodRow, 'id' | 'name' | 'records' | 'status' | 'dnsError'>): Promise<boolean> {
  const outcome = await applyDns(deps, p.id, p.name, p.records);
  const now = clockOf(deps);
  const same = and(eq(pods.id, p.id), eq(pods.status, p.status), unchanged(p));
  if (outcome !== 'ok') {
    await deps.db.update(pods).set({ dnsError: dnsErrorText(outcome), updatedAt: now }).where(same);
    return false;
  }
  if (p.status === 'pending') await settle(deps, p.id, 'ok', unchanged(p));
  // A reserved pod never gets dns_synced_at here: it marks the first activation ("pod live" mail).
  else if (p.status === 'reserved') await deps.db.update(pods).set({ dnsError: null }).where(same);
  else await deps.db.update(pods).set({ dnsSyncedAt: now, dnsError: null }).where(same);
  // Same rule as the pending retry: a pod suspended while we re-applied must not keep the records.
  await undoIfSuspended(deps, p.id);
  return true;
}

async function drift(deps: Deps, dns: SpaceshipDnsProvider, journal: DnsJournal, meter: Meter) {
  // Zone first, then the journal: a record written after the listing has its journal row already (journal before
  // write), so it can only look "desired but missing" (a harmless re-apply), never "unjournaled".
  const zone = await dns.listZone();
  const rows = await journal.all();
  const live = await deps.db.select({ id: pods.id, name: pods.name, records: pods.records, status: pods.status, dnsError: pods.dnsError }).from(pods);
  const desired = new Map<number, DesiredPod>(live.map((p) => [p.id, { name: p.name, sets: toRecordSets(p.name, p.records), status: p.status }]));
  const plan = planSync({ desired, zone, journal: rows }, dns.domain);
  if (plan.capped) {
    const counts = plan.capCounts ?? { deletes: 0, drops: 0 };
    await deps.db.insert(auditLog).values({ userId: null, actor: 'system', action: 'sync_cap', podName: null, before: null, after: counts, createdAt: clockOf(deps) });
    await notifyAdmin(deps, adminSyncCap(counts.deletes + counts.drops));
    return { capped: true, ...counts, foreign: plan.foreign.length } as DriftCapped;
  }
  const applied = await dns.applySyncPlan(plan);
  const byId = new Map(live.map((p) => [p.id, p]));
  const result: DriftCounts = { capped: false, ...applied, reapplied: 0, reapplyFailed: 0, foreign: plan.foreign.length };
  for (const id of plan.reapply) {
    const p = byId.get(id);
    if (!p || ((p.status === 'pending' || p.status === 'reserved') && isPermanent(p.dnsError))) continue;
    if (!meter.left()) break;
    if (await reapplyPod(deps, p)) result.reapplied++;
    else result.reapplyFailed++;
  }
  return result;
}

/** A shared label worth a provider call during drift: always on Azure or the fake; on Spaceship only with rows or journal rows. */
async function sharedInUse(deps: Deps, label: string): Promise<boolean> {
  if (!(deps.dns instanceof SpaceshipDnsProvider)) return true;
  const [row] = await deps.db.select({ id: sharedTxt.id }).from(sharedTxt).where(eq(sharedTxt.label, label)).limit(1);
  if (row) return true;
  const [journaled] = await deps.db.select({ id: dnsRecords.id }).from(dnsRecords).where(eq(dnsRecords.name, label)).limit(1);
  return !!journaled;
}

/**
 * Shared verification sets: drop expired rows (and rows of pods that no longer publish), then re-write each label with
 * a change not yet applied (version > applied_version: a lost row, a failed or busy write) or a lease that expired
 * mid-run, and when drift is due every preset label in use (repairs drift). Each write takes the label lease, so it
 * never overlaps a user's add or removal. Budget-aware like the rest.
 */
async function reconcileShared(deps: Deps, meter: Meter, drift: boolean): Promise<SharedCounts> {
  const { removed, labels: touched } = await expireSharedTxt(deps);
  const out: SharedCounts = { removed, synced: 0, failed: 0, busy: 0, skipped: 0 };
  const labels = new Set([...touched, ...(await sharedLabelsBehind(deps))]);
  if (drift) for (const label of sharedLabels()) if (!labels.has(label) && (await sharedInUse(deps, label))) labels.add(label);
  for (const label of labels) {
    if (!meter.left()) {
      out.skipped++;
      continue;
    }
    const r = await syncSharedTxt(deps, label);
    if (r === 'ok') out.synced++;
    else if (r === 'busy') out.busy++;
    else out.failed++;
  }
  return out;
}

/**
 * Retry pending pods and reserved pods with an unfinished TXT write, finish deleting ones
 * (never suspended), within the request budget, then (when due) the journal drift with its 20-record cap. Before
 * the DNS work, delivers due Podu Desk outbox rows (no separate cron). Pings the database. Returns counts only.
 */
export async function runSync(deps: Deps, opts: SyncOptions = {}): Promise<SyncSummary> {
  await deps.db.execute(sql`select 1`);
  const budget = opts.budget ?? syncBudgetFromEnv();
  const meter = requestMeter(deps, budget, opts);
  // The desk outbox goes first with a small fixed slice (10 s / 25 rows), so DNS work can't starve it; the DNS
  // deadline (counted from the start) includes that slice, so the run still ends well inside Vercel's 60 s.
  const desk = await drainDesk(deps, opts.desk);
  const pending = await retryPending(deps, meter);
  const reserved = await retryReserved(deps, meter);
  const deleting = await finishDeleting(deps, meter);

  let driftResult: SyncSummary['drift'] = 'not-due';
  if (opts.drift) {
    if (!(deps.dns instanceof SpaceshipDnsProvider)) driftResult = 'skipped';
    else if (!meter.left()) driftResult = 'budget';
    else {
      try {
        driftResult = await drift(deps, deps.dns, opts.journal ?? new DbJournal(deps.db), meter);
      } catch (e) {
        if (!(e instanceof DnsError)) throw e;
        logFailure('Sync drift failed', e);
        driftResult = 'error';
      }
    }
  }
  const shared = await reconcileShared(deps, meter, !!opts.drift);
  return { ok: true, db: 'ok', budget, requests: meter.used(), ...meter.state, pending, reserved, deleting, drift: driftResult, shared, desk };
}

/** The outbox pass; a database error there never fails the DNS sync (logged by class, retried next run). */
async function drainDesk(deps: Deps, opts: DrainOptions = {}): Promise<DeskSummary | 'error'> {
  try {
    return await drainOutbox(deps, opts);
  } catch (e) {
    logFailure('Sync: desk outbox failed', e);
    return 'error';
  }
}
