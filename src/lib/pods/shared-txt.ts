import { and, eq, lte } from 'drizzle-orm';
import { isUniqueViolation } from '@/db/errors';
import { auditLog, pods, sharedTxt } from '@/db/schema';
import { LOCKED, lockedChange, normName, TAKEN_DOWN, type ChangeLimit, type Deps, type ServiceError, type SessionUser, type Writer } from './service';
import {
  sharedBusyMessage,
  sharedPreset,
  SHARED_TXT_CHANGES_PER_HOUR,
  SHARED_TXT_MAX_CHARS,
  SHARED_TXT_MAX_VALUES,
  SHARED_TXT_PER_POD,
  SHARED_TXT_TTL_DAYS,
} from './shared-presets';
import { bumpSharedVersion, liveSharedValues, lockSharedLabel, syncSharedTxt } from './shared-sync';

const DAY_MS = 86_400_000;
const err = (status: ServiceError['status'], error: string): ServiceError => ({ ok: false, status, error });
const NOT_FOUND = err(404, 'Pod not found.');
const BANNED_CHANGE = "Your account can't change pods.";
const DELETING = err(409, 'This pod is being deleted.');
const DUPLICATE = err(409, 'That value is already added.');
const SHARED_CHANGES: ChangeLimit = { actions: ['shared_txt_add', 'shared_txt_remove'], perHour: SHARED_TXT_CHANGES_PER_HOUR };
const clock = (d: Pick<Deps, 'now'>) => (d.now ?? (() => new Date()))();
const isError = (x: object): x is ServiceError => 'ok' in x && x.ok === false;

/** The shared value as My Pods shows it (the DNS name, the stored value and when it is removed). */
export type SharedTxtAdded = { id: number; name: string; value: string; expiresAt: string };
export type SharedAddResult = { ok: true; status: 'active' | 'pending'; value: SharedTxtAdded } | ServiceError;
export type SharedRemoveResult = { ok: true; status: 'removed' | 'pending' } | ServiceError;

function audit(w: Writer, now: Date, u: SessionUser, action: string, podName: string, before: unknown, after: unknown) {
  return w.insert(auditLog).values({ userId: u.id, actor: '@' + u.login, action, podName, before, after, createdAt: now });
}

function podStateError(status: string): ServiceError | null {
  if (status === 'suspended') return err(403, TAKEN_DOWN);
  if (status === 'deleting') return DELETING;
  return null;
}

/**
 * A pod that points at a host (CNAME or A) may publish a host's verification value, and so may a reserved pod (the host
 * asks for verification before the domain points to it); never an NS pod.
 */
const mayPublish = (p: Pick<typeof pods.$inferSelect, 'status' | 'records'>) => {
  if (p.status === 'reserved') return true;
  const at = p.records['@'];
  return !!at && !at.NS?.length && (at.CNAME !== undefined || !!at.A?.length);
};

/**
 * Adds a host's verification value (e.g. Vercel's `vc-domain-verify=alice.podu.dev,…`) to the shared set at the zone
 * parent (`_vercel.podu.dev`). Only the pod's owner, only for a reserved pod or a live one that points at a host, only a value whose
 * domain is the pod or a name under it. Under the label lock: at most SHARED_TXT_PER_POD values per pod and, for the
 * whole set, SHARED_TXT_MAX_VALUES values and SHARED_TXT_MAX_CHARS characters (refused when full; nobody's value is
 * dropped). The row is saved first, then the whole set is written. A temporary DNS failure keeps the row (the sync
 * cron writes it: status pending); a permanent refusal removes it again.
 */
export async function addSharedTxt(deps: Deps, user: SessionUser, podName: string, presetId: string, rawValue: string): Promise<SharedAddResult> {
  const preset = sharedPreset(presetId);
  if (!preset) return err(400, 'Unknown verification type.');
  const n = normName(podName);
  const [pod] = await deps.db.select().from(pods).where(eq(pods.name, n));
  if (!pod || pod.userId !== user.id) return NOT_FOUND;
  const state = podStateError(pod.status);
  if (state) return state;
  const needsHost = err(400, `${preset.title} verification needs a pod that points at a host (a CNAME or A record).`);
  if (!mayPublish(pod)) return needsHost;
  const parsed = preset.parse(rawValue, n);
  if (!parsed.ok) return err(400, parsed.error);

  const now = clock(deps);
  let saved: { id: number; expiresAt: Date } | ServiceError;
  try {
    saved = await lockedChange(deps, user, BANNED_CHANGE, async (tx) => {
      await lockSharedLabel(tx, preset.label);
      const [p] = await tx.select({ userId: pods.userId, status: pods.status, records: pods.records }).from(pods).where(eq(pods.id, pod.id));
      if (!p || p.userId !== user.id) return NOT_FOUND;
      const locked = LOCKED.includes(p.status) ? podStateError(p.status) : null;
      if (locked) return locked;
      if (!mayPublish(p)) return needsHost;
      // An expired value of this pod is gone from DNS already (or at the next sync): clear it so it can be added again.
      await tx.delete(sharedTxt).where(and(eq(sharedTxt.podId, pod.id), eq(sharedTxt.label, preset.label), lte(sharedTxt.expiresAt, now)));
      const mine = await tx.select({ value: sharedTxt.value }).from(sharedTxt).where(and(eq(sharedTxt.podId, pod.id), eq(sharedTxt.label, preset.label)));
      if (mine.some((r) => r.value === parsed.value)) return DUPLICATE;
      if (mine.length >= SHARED_TXT_PER_POD) {
        return err(409, `A pod can have ${SHARED_TXT_PER_POD} ${preset.title} verification values at a time. Remove one first.`);
      }
      const live = await liveSharedValues(tx, preset.label, now);
      const chars = live.reduce((sum, v) => sum + v.value.length, 0);
      if (live.length >= SHARED_TXT_MAX_VALUES || chars + parsed.value.length > SHARED_TXT_MAX_CHARS) {
        console.warn('Shared verification set is full', preset.label, live.length, chars);
        return err(409, sharedBusyMessage(preset.title));
      }
      const expiresAt = new Date(now.getTime() + SHARED_TXT_TTL_DAYS * DAY_MS);
      const [row] = await tx.insert(sharedTxt).values({ podId: pod.id, label: preset.label, value: parsed.value, createdAt: now, expiresAt }).returning({ id: sharedTxt.id });
      await bumpSharedVersion(tx, preset.label);
      await audit(tx, now, user, 'shared_txt_add', n, null, { preset: preset.id, label: preset.label, value: parsed.value, expiresAt: expiresAt.toISOString() });
      return { id: row.id, expiresAt };
    }, SHARED_CHANGES);
  } catch (e) {
    if (isUniqueViolation(e, 'shared_txt_label_value_uq')) return DUPLICATE;
    throw e;
  }
  if (isError(saved)) return saved;

  const value: SharedTxtAdded = { id: saved.id, name: `${preset.label}.podu.dev`, value: parsed.value, expiresAt: saved.expiresAt.toISOString() };
  const outcome = await syncSharedTxt(deps, preset.label);
  if (outcome === 'ok') return { ok: true, status: 'active', value };
  // Another writer holds the set (it or the next cron run writes this value), or DNS failed for now.
  if (outcome === 'busy' || outcome.retryable) return { ok: true, status: 'pending', value };
  // Refused for good: nothing of the set was written. Take the row back out; the cron reconciles the rest.
  const savedId = saved.id;
  await deps.db.transaction(async (tx) => {
    const gone = await tx.delete(sharedTxt).where(eq(sharedTxt.id, savedId)).returning({ id: sharedTxt.id });
    if (gone.length) await bumpSharedVersion(tx, preset.label);
  });
  await audit(deps.db, clock(deps), user, 'shared_txt_add_failed', n, null, { preset: preset.id, label: preset.label, value: parsed.value, error: outcome.message });
  return err(409, `${preset.title} verification can't be added right now. Try again later or write to support@podu.dev.`);
}

/** Removes one of the pod's shared values (owner only) and rewrites the set. A DNS failure is left for the sync cron. */
export async function removeSharedTxt(deps: Deps, user: SessionUser, podName: string, id: number): Promise<SharedRemoveResult> {
  const n = normName(podName);
  const [pod] = await deps.db.select().from(pods).where(eq(pods.name, n));
  if (!pod || pod.userId !== user.id) return NOT_FOUND;
  const state = podStateError(pod.status);
  if (state) return state;
  if (!Number.isSafeInteger(id) || id <= 0) return err(404, 'That verification value was not found.');
  const now = clock(deps);
  const gone = await lockedChange(deps, user, BANNED_CHANGE, async (tx) => {
    const [row] = await tx.delete(sharedTxt).where(and(eq(sharedTxt.id, id), eq(sharedTxt.podId, pod.id))).returning({ label: sharedTxt.label, value: sharedTxt.value });
    if (!row) return err(404, 'That verification value was not found.');
    await bumpSharedVersion(tx, row.label);
    await audit(tx, now, user, 'shared_txt_remove', n, { label: row.label, value: row.value }, null);
    return { label: row.label };
  }, SHARED_CHANGES);
  if (isError(gone)) return gone;
  const outcome = await syncSharedTxt(deps, gone.label);
  return { ok: true, status: outcome === 'ok' ? 'removed' : 'pending' };
}
