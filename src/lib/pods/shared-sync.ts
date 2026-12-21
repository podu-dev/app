import { randomUUID } from 'node:crypto';
import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, lte, ne, notInArray, or, sql } from 'drizzle-orm';
import { auditLog, pods, sharedTxt, sharedTxtSync, users } from '@/db/schema';
import { DnsError, type SharedFence, type SharedValue } from '@/lib/dns/types';
import { notifyAdmin } from '@/lib/mail/notify';
import { adminSharedTxtRefused } from '@/lib/mail/templates';
import { sharedPresetForLabel, SHARED_PRESETS } from './shared-presets';
import type { Deps, Writer } from './service';

/**
 * Pod statuses whose shared values are published. A reserved pod publishes too (verification before
 * pointing). A taken-down or deleting pod publishes none.
 */
export const SHARED_LIVE_STATUSES = ['reserved', 'pending', 'active', 'broken'];
/**
 * How long one writer holds a label (stamped with the database clock). A writer does not rely on finishing within it:
 * every DNS write is fenced by a local deadline SHARED_LEASE_MARGIN_MS before the lease ends (taken from the local
 * clock read before the claim), so a slow round (Azure: token + 4 × GET/PUT at 8 s; Spaceship: a long paged listing)
 * stops writing once the lease could have passed to another writer. Shorter than the 5-minute cron period.
 */
export const SHARED_LEASE_MS = 120_000;
/** Fence margin: one provider call timeout (8 s) that may already be in flight, plus slack for clock skew. */
export const SHARED_LEASE_MARGIN_MS = 20_000;
/** Rewrites one writer makes when the version moves under it; after that the cron finishes. */
export const SHARED_SYNC_ROUNDS = 3;
/** At most one admin mail per label in this time about a permanent refusal. */
export const SHARED_ALERT_EVERY_MS = 86_400_000;

const clock = (d: Pick<Deps, 'now'>) => (d.now ?? (() => new Date()))();
/**
 * The database clock for lease stamps and comparisons (now()), so app instances with skewed clocks agree. A test that
 * injects `deps.now` drives the lease with that time instead, deterministically.
 */
const dbNow = (d: Pick<Deps, 'now'>) => (d.now ? sql`${d.now().toISOString()}::timestamptz` : sql`now()`);
const leaseEnd = (d: Pick<Deps, 'now'>) => sql`${dbNow(d)} + (${SHARED_LEASE_MS} * interval '1 millisecond')`;
/** Local deadline for writes under a lease claimed or renewed at `start` (read before the claim query). */
const fenceFrom = (d: Pick<Deps, 'now'>, start: number): SharedFence => {
  const deadline = start + SHARED_LEASE_MS - SHARED_LEASE_MARGIN_MS;
  return () => clock(d).getTime() < deadline;
};

/**
 * Serialises adds at one label for the rest of the caller's (short) transaction, so the cap and per-pod checks can't
 * race. No DNS call ever happens while it is held. Transaction-scoped: released at commit or rollback.
 */
export async function lockSharedLabel(w: Writer, label: string): Promise<void> {
  await w.execute(sql`select pg_advisory_xact_lock(hashtext(${'shared_txt:' + label}))`);
}

/** Bumps the label's version. Call it in the same transaction as the row change it announces. */
export async function bumpSharedVersion(w: Writer, label: string): Promise<void> {
  await w
    .insert(sharedTxtSync)
    .values({ label, version: 1 })
    .onConflictDoUpdate({ target: sharedTxtSync.label, set: { version: sql`${sharedTxtSync.version} + 1` } });
}

/**
 * Pods that point at a host: a CNAME or at least one A record at "@", and no NS (a delegated pod publishes nothing at
 * the parent). Written out on the jsonb so a switch to NS removes the values at the next sync.
 */
const pointsAtHost = sql`((${pods.records}->'@'->>'CNAME') is not null or (jsonb_typeof(${pods.records}->'@'->'A') = 'array' and jsonb_array_length(${pods.records}->'@'->'A') > 0)) and (${pods.records}->'@'->'NS') is null`;
/** A pod whose shared values may be published: reserved (not pointed yet), or pointing at a host. */
const mayPublish = sql`coalesce(${pods.status} = 'reserved' or (${pointsAtHost}), false)`;

/** Rows that are live at `now`: not expired, the pod is live (or reserved) and may publish, and its owner is not banned. */
const liveWhere = (now: Date) => and(gt(sharedTxt.expiresAt, now), inArray(pods.status, SHARED_LIVE_STATUSES), isNull(users.bannedAt), mayPublish);

/** The live values at one label, oldest first. */
export async function liveSharedValues(w: Writer, label: string, now: Date): Promise<(SharedValue & { id: number })[]> {
  return w
    .select({ id: sharedTxt.id, value: sharedTxt.value, podId: sharedTxt.podId })
    .from(sharedTxt)
    .innerJoin(pods, eq(pods.id, sharedTxt.podId))
    .innerJoin(users, eq(users.id, pods.userId))
    .where(and(eq(sharedTxt.label, label), liveWhere(now)))
    .orderBy(asc(sharedTxt.id));
}

/**
 * Takes the label's lease when it is free or expired (one short transaction), stamped with the database clock.
 * Returns the write fence (from the local clock read before the claim), or null when another writer holds it.
 */
async function claimLease(deps: Deps, label: string, owner: string): Promise<SharedFence | null> {
  const start = clock(deps).getTime();
  const got = await deps.db.transaction(async (tx) => {
    await tx.insert(sharedTxtSync).values({ label }).onConflictDoNothing();
    return tx
      .update(sharedTxtSync)
      .set({ leaseUntil: leaseEnd(deps), leaseOwner: owner })
      .where(and(eq(sharedTxtSync.label, label), or(isNull(sharedTxtSync.leaseUntil), sql`${sharedTxtSync.leaseUntil} <= ${dbNow(deps)}`)))
      .returning({ label: sharedTxtSync.label });
  });
  return got.length ? fenceFrom(deps, start) : null;
}

/** Gives the lease back without marking anything applied (the cron sees version > applied_version). */
async function releaseLease(deps: Deps, label: string, owner: string): Promise<void> {
  await deps.db.transaction(async (tx) => {
    await tx.update(sharedTxtSync).set({ leaseUntil: null, leaseOwner: null }).where(and(eq(sharedTxtSync.label, label), eq(sharedTxtSync.leaseOwner, owner)));
  });
}

type Finish = 'done' | { again: SharedFence } | 'lost';

/**
 * After a successful write of version `v` (one short transaction): when the version is still `v`, mark it applied and
 * release. When it moved, keep the lease and write again. When the lease was lost (it expired mid-run and another
 * writer took it), bump the version so that writer or the next cron run rewrites from fresh data.
 */
async function finishRound(deps: Deps, label: string, owner: string, v: number): Promise<Finish> {
  const start = clock(deps).getTime();
  return deps.db.transaction(async (tx): Promise<Finish> => {
    const done = await tx
      .update(sharedTxtSync)
      .set({ appliedVersion: v, leaseUntil: null, leaseOwner: null })
      .where(and(eq(sharedTxtSync.label, label), eq(sharedTxtSync.leaseOwner, owner), eq(sharedTxtSync.version, v)))
      .returning({ label: sharedTxtSync.label });
    if (done.length) return 'done';
    // Renew only a lease still ours and not yet run out: an expired lease is free for the next writer to take.
    const kept = await tx
      .update(sharedTxtSync)
      .set({ leaseUntil: leaseEnd(deps) })
      .where(and(eq(sharedTxtSync.label, label), eq(sharedTxtSync.leaseOwner, owner), sql`${sharedTxtSync.leaseUntil} > ${dbNow(deps)}`))
      .returning({ label: sharedTxtSync.label });
    if (kept.length) return { again: fenceFrom(deps, start) };
    await bumpSharedVersion(tx, label);
    return 'lost';
  });
}

/** Mails the admin about a permanent refusal at most once per label per SHARED_ALERT_EVERY_MS. */
async function alertOnce(deps: Deps, label: string): Promise<void> {
  const now = clock(deps);
  const due = await deps.db
    .update(sharedTxtSync)
    .set({ alertedAt: now })
    .where(and(eq(sharedTxtSync.label, label), or(isNull(sharedTxtSync.alertedAt), lt(sharedTxtSync.alertedAt, new Date(now.getTime() - SHARED_ALERT_EVERY_MS)))))
    .returning({ label: sharedTxtSync.label });
  if (due.length) await notifyAdmin(deps, adminSharedTxtRefused(label));
}

/** 'ok': DNS holds the database's set. 'busy': another writer holds the label; it (or the cron) writes the change. */
export type SharedSyncOutcome = 'ok' | 'busy' | DnsError;

/**
 * Writes the whole shared set at `label` from the database, with no transaction open during any DNS call:
 * 1. claim the label's lease (short transaction); someone else holding it → 'busy';
 * 2. read the version, then the live values (a change after the version read bumps it, so it is never missed);
 * 3. hand the values to the provider (Spaceship commits its journal rows itself, before its PUT);
 * 4. finish (short transaction): version unchanged → applied and released; moved → write again (at most
 *    SHARED_SYNC_ROUNDS rounds, then release for the cron); lease lost → bump the version and stop.
 * A DnsError releases the lease and is returned; a permanent one is mailed to the admin (once a day per label).
 */
export async function syncSharedTxt(deps: Deps, label: string): Promise<SharedSyncOutcome> {
  if (!sharedPresetForLabel(label)) throw new Error('Not a shared verification name');
  const owner = randomUUID();
  let stillMine = await claimLease(deps, label, owner);
  if (!stillMine) return 'busy';
  for (let round = 0; round < SHARED_SYNC_ROUNDS; round++) {
    const [state] = await deps.db.select({ version: sharedTxtSync.version }).from(sharedTxtSync).where(eq(sharedTxtSync.label, label));
    const values = await liveSharedValues(deps.db, label, clock(deps));
    try {
      await deps.dns.applyShared(label, values.map(({ value, podId }) => ({ value, podId })), stillMine);
    } catch (e) {
      await releaseLease(deps, label, owner);
      if (!(e instanceof DnsError)) throw e;
      console.error('Shared verification sync failed', e.retryable ? 'retryable' : 'permanent');
      if (!e.retryable) await alertOnce(deps, label);
      return e;
    }
    const finished = await finishRound(deps, label, owner, state?.version ?? 0);
    if (finished === 'done') return 'ok';
    if (finished === 'lost') return 'busy';
    stillMine = finished.again;
  }
  await releaseLease(deps, label, owner);
  return 'busy';
}

/** Labels the cron must write: a change not yet applied, or a lease that expired mid-run. */
export async function sharedLabelsBehind(deps: Deps): Promise<string[]> {
  const rows = await deps.db
    .select({ label: sharedTxtSync.label })
    .from(sharedTxtSync)
    .where(or(ne(sharedTxtSync.version, sharedTxtSync.appliedVersion), and(isNotNull(sharedTxtSync.leaseOwner), sql`${sharedTxtSync.leaseUntil} <= ${dbNow(deps)}`)));
  return rows.map((r) => r.label).filter((l) => sharedPresetForLabel(l));
}

/**
 * Lifecycle hook (pod delete, takedown, ban, release, NS approval): removes every shared value of the pod and
 * re-syncs the labels it held. Call it before the pod row is deleted (the cascade would hide which labels to re-sync).
 * Never throws: it runs inside loops over pods whose own DNS removal must still happen. A failure is logged by error
 * class; the version bump (or, if the delete itself failed, the cron's expireSharedTxt) gets the set right later.
 */
export async function removePodSharedTxt(deps: Deps, podId: number): Promise<void> {
  try {
    const labels = await deps.db.transaction(async (tx) => {
      const gone = await tx.delete(sharedTxt).where(eq(sharedTxt.podId, podId)).returning({ label: sharedTxt.label });
      const ls = [...new Set(gone.map((g) => g.label))];
      for (const l of ls) await bumpSharedVersion(tx, l);
      return ls;
    });
    for (const label of labels) await syncSharedTxt(deps, label);
  } catch (e) {
    console.error('Shared verification removal failed, left for the sync', e instanceof Error ? e.name : 'unknown error');
  }
}

/**
 * Cron: deletes rows that are expired or whose pod no longer publishes (taken down, deleting, owner banned, neither
 * reserved nor pointing at a host), with a system audit row each and a version bump per label. Returns how many went and the labels.
 */
export async function expireSharedTxt(deps: Deps): Promise<{ removed: number; labels: string[] }> {
  const now = clock(deps);
  const dead = await deps.db
    .select({ id: sharedTxt.id, podName: pods.name })
    .from(sharedTxt)
    .innerJoin(pods, eq(pods.id, sharedTxt.podId))
    .innerJoin(users, eq(users.id, pods.userId))
    .where(or(lte(sharedTxt.expiresAt, now), notInArray(pods.status, SHARED_LIVE_STATUSES), isNotNull(users.bannedAt), sql`not ${mayPublish}`));
  if (dead.length === 0) return { removed: 0, labels: [] };
  const names = new Map(dead.map((d) => [d.id, d.podName]));
  const gone = await deps.db.transaction(async (tx) => {
    const rows = await tx
      .delete(sharedTxt)
      .where(inArray(sharedTxt.id, [...names.keys()]))
      .returning({ id: sharedTxt.id, label: sharedTxt.label, value: sharedTxt.value, expiresAt: sharedTxt.expiresAt });
    if (rows.length === 0) return rows;
    await tx.insert(auditLog).values(
      rows.map((g) => ({
        userId: null,
        actor: 'system',
        action: 'shared_txt_expire',
        podName: names.get(g.id) ?? null,
        before: { label: g.label, value: g.value, expired: g.expiresAt.getTime() <= now.getTime() },
        after: null,
        createdAt: now,
      })),
    );
    for (const l of new Set(rows.map((g) => g.label))) await bumpSharedVersion(tx, l);
    return rows;
  });
  return { removed: gone.length, labels: [...new Set(gone.map((g) => g.label))] };
}

/** Every preset label, for the hourly reconcile. */
export const sharedLabels = (): string[] => SHARED_PRESETS.map((p) => p.label);

export type SharedTxtEntry = { id: number; preset: string; name: string; value: string; expiresAt: string };

/** Live shared values of the given pods, by pod id (for My Pods, Look up and the pod page's public record). */
export async function sharedTxtByPod(db: Writer, podIds: number[], now: Date, zone = 'podu.dev'): Promise<Map<number, SharedTxtEntry[]>> {
  const out = new Map<number, SharedTxtEntry[]>();
  if (podIds.length === 0) return out;
  const rows = await db
    .select({ id: sharedTxt.id, podId: sharedTxt.podId, label: sharedTxt.label, value: sharedTxt.value, expiresAt: sharedTxt.expiresAt })
    .from(sharedTxt)
    .where(and(inArray(sharedTxt.podId, podIds), gt(sharedTxt.expiresAt, now)))
    .orderBy(asc(sharedTxt.id));
  for (const r of rows) {
    const preset = sharedPresetForLabel(r.label);
    if (!preset) continue;
    const list = out.get(r.podId) ?? [];
    list.push({ id: r.id, preset: preset.id, name: `${r.label}.${zone}`, value: r.value, expiresAt: r.expiresAt.toISOString() });
    out.set(r.podId, list);
  }
  return out;
}
