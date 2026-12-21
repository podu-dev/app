import { and, eq } from 'drizzle-orm';
import { pods, users } from '@/db/schema';
import { applyDns, dnsErrorText, normName, reserveUntil, settle, type Deps, type SessionUser } from '@/lib/pods/service';
import { removePodSharedTxt } from '@/lib/pods/shared-sync';
import { adminAudit, applyAndSettle, clockOf, deleteDns, err, requiredNote, type AdminResult } from './common';

/** A reserved pod too: a permanent dns_error stops the sync's retries, and Re-sync is the admin's retry (PERMANENT_DNS_ERROR). */
export const RESYNCABLE: readonly string[] = ['active', 'pending', 'broken', 'reserved'];
const NOT_FOUND = err(404, 'Pod not found.');

const podNamed = async (deps: Deps, name: string) => (await deps.db.select().from(pods).where(eq(pods.name, normName(name))))[0];

/**
 * Release a taken-down pod: its DNS records are removed (best effort: on Spaceship a leftover stays journaled to the
 * gone pod id and the sync deletes it), then the row is deleted with an audit `release` (before.reason 'admin',
 * before.note the admin's required reason, 3–500 characters). The name is free again at once.
 */
export async function releasePod(deps: Deps, admin: SessionUser, name: string, note: string): Promise<AdminResult> {
  const n = requiredNote(note);
  if ('ok' in n) return n;
  const pod = await podNamed(deps, name);
  if (!pod) return NOT_FOUND;
  if (pod.status !== 'suspended') return err(409, 'Only a taken-down pod can be released.');
  await removePodSharedTxt(deps, pod.id);
  await deleteDns(deps, pod.id);
  const now = clockOf(deps);
  return deps.db.transaction(async (tx): Promise<AdminResult> => {
    const [gone] = await tx.delete(pods).where(and(eq(pods.id, pod.id), eq(pods.status, 'suspended'))).returning({ records: pods.records });
    if (!gone) return err(409, 'Only a taken-down pod can be released.');
    await adminAudit(tx, now, admin, 'release', pod.name, { reason: 'admin', note: n.note, records: gone.records }, null);
    return { ok: true };
  });
}

const RESTORE_REFUSED = err(409, "The DNS provider refused this pod's records: they could not be written. The pod stays taken down.");
const RESTORE_OVERTAKEN = err(409, "The DNS provider refused this pod's records, but the owner changed the pod meanwhile: it is live again with the owner's new records.");

/**
 * Restore a taken-down pod (the admin's reason, 3–500 characters, goes in the audit row): status pending (with audit)
 * in one transaction, then DNS re-applied. The owner must not be
 * banned. A permanent refusal puts the pod back to suspended (whatever was written is then removed), audited
 * `restore_failed`; an owner edit that settled meanwhile is left alone. A pod taken down before it was ever pointed
 * (no host) goes back to reserved with a fresh RESERVE_DAYS clock and no reminders sent (restoreReserved).
 */
export async function restorePod(deps: Deps, admin: SessionUser, name: string, note: string): Promise<AdminResult<{ status: 'active' | 'pending' | 'reserved' }>> {
  const n = requiredNote(note);
  if ('ok' in n) return n;
  const now = clockOf(deps);
  const out = await deps.db.transaction(async (tx) => {
    const [pod] = await tx.select().from(pods).where(eq(pods.name, normName(name))).for('update');
    if (!pod) return NOT_FOUND;
    if (pod.status !== 'suspended') return err(409, 'Only a taken-down pod can be restored.');
    const [owner] = await tx.select({ bannedAt: users.bannedAt }).from(users).where(eq(users.id, pod.userId)).for('update');
    if (owner?.bannedAt) return err(409, 'The owner is banned. Unban them first.');
    // A never-pointed pod gets a fresh clock: the takedown must not eat the owner's window.
    const clock = pod.host === null ? { reservedUntil: reserveUntil(now), reminder7At: null, reminder1At: null } : null;
    const status = clock ? 'reserved' : 'pending';
    await tx.update(pods).set({ status, dnsError: null, updatedAt: now, ...clock }).where(eq(pods.id, pod.id));
    await adminAudit(tx, now, admin, 'restore', pod.name, { status: 'suspended' }, clock ? { status, reservedUntil: clock.reservedUntil.toISOString(), note: n.note } : { status, note: n.note });
    return { ok: true as const, pod };
  });
  if (!out.ok) return out;
  if (out.pod.host === null) return restoreReserved(deps, out.pod);
  const status = await applyAndSettle(deps, out.pod.id, out.pod.name, out.pod.records);
  if (typeof status !== 'object') return { ok: true, status };
  const refused = status.refused.message;
  // Suspend first, then remove DNS: an owner edit that already settled (active) meanwhile keeps its records, and one
  // still in flight loses to the suspension and drops its own records.
  const keep = await deps.db.transaction(async (tx) => {
    const back = await tx.update(pods).set({ status: 'suspended', dnsError: refused, updatedAt: clockOf(deps) }).where(and(eq(pods.id, out.pod.id), eq(pods.status, 'pending'))).returning({ id: pods.id });
    const [cur] = back.length ? [{ status: 'suspended' }] : await tx.select({ status: pods.status }).from(pods).where(eq(pods.id, out.pod.id));
    await adminAudit(tx, clockOf(deps), admin, 'restore_failed', out.pod.name, { status: 'pending' }, { status: cur?.status ?? null, error: refused });
    return !!cur && !['suspended', 'deleting'].includes(cur.status);
  });
  if (keep) return RESTORE_OVERTAKEN;
  await deleteDns(deps, out.pod.id);
  return RESTORE_REFUSED;
}

/**
 * A restored never-pointed pod is reserved again; only its `_x` TXT records (if any) go back into DNS. A failure is
 * left as dns_error for the sync, which retries reserved pods with one; the pod stays reserved either way.
 */
async function restoreReserved(deps: Deps, pod: typeof pods.$inferSelect): Promise<AdminResult<{ status: 'reserved' }>> {
  if (Object.keys(pod.records).length === 0) return { ok: true, status: 'reserved' };
  const outcome = await applyDns(deps, pod.id, pod.name, pod.records);
  const dnsError = outcome === 'ok' ? null : dnsErrorText(outcome);
  await deps.db.update(pods).set({ dnsError }).where(and(eq(pods.id, pod.id), eq(pods.status, 'reserved')));
  // A takedown that landed while we applied must not keep the records.
  const [after] = await deps.db.select({ status: pods.status }).from(pods).where(eq(pods.id, pod.id));
  if (after?.status === 'suspended') await deleteDns(deps, pod.id);
  return { ok: true, status: 'reserved' };
}

/**
 * Re-sync: re-apply a live, pending, broken or reserved pod's records. A pending pod settles as usual; an active or
 * broken pod keeps its status (the scan owns broken) and only gets dns_synced_at / dns_error; a reserved pod only gets
 * dns_error. Audited with the outcome.
 */
export async function resyncPod(deps: Deps, admin: SessionUser, name: string): Promise<AdminResult<{ status: string; dnsError: string | null }>> {
  const pod = await podNamed(deps, name);
  if (!pod) return NOT_FOUND;
  if (!RESYNCABLE.includes(pod.status)) return err(409, 'Only a live, pending, broken or reserved pod can be re-synced.');
  const outcome = await applyDns(deps, pod.id, pod.name, pod.records);
  const now = clockOf(deps);
  const same = and(eq(pods.id, pod.id), eq(pods.status, pod.status));
  let status: string = pod.status;
  if (pod.status === 'pending') {
    status = (await settle(deps, pod.id, outcome)) ?? status;
  } else if (pod.status === 'reserved') {
    // Stays reserved; dns_synced_at marks the first activation, so it is never set here. Same dns_error rule as an
    // owner's TXT edit: a permanent refusal keeps its prefix, a retryable one is left for the sync.
    await deps.db.update(pods).set({ dnsError: outcome === 'ok' ? null : dnsErrorText(outcome) }).where(same);
  } else if (outcome === 'ok') {
    await deps.db.update(pods).set({ dnsSyncedAt: now, dnsError: null }).where(same);
  } else {
    await deps.db.update(pods).set({ dnsError: outcome.message }).where(same);
  }
  // A takedown that landed while we applied must not keep the records.
  const [after] = await deps.db.select({ status: pods.status }).from(pods).where(eq(pods.id, pod.id));
  if (after?.status === 'suspended') await deleteDns(deps, pod.id);
  await adminAudit(deps.db, now, admin, 'resync', pod.name, null, { ok: outcome === 'ok' });
  return { ok: true, status: after?.status ?? status, dnsError: outcome === 'ok' ? null : outcome.message };
}
