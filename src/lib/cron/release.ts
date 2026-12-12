import { and, eq, lte, notInArray } from 'drizzle-orm';
import { auditLog, pods, type LastScan } from '@/db/schema';
import { DnsError } from '@/lib/dns/types';
import { notifyAdmin, notifyUser } from '@/lib/mail/notify';
import { adminSafeBrowsing, podReleased, podTakenDown, reserveReleased } from '@/lib/mail/templates';
import { unpublished, type Deps } from '@/lib/pods/service';
import { removePodSharedTxt } from '@/lib/pods/shared-sync';
import { dropDdnsToken } from '@/lib/pods/ddns-token';
import { clockOf, logFailure, ownerEmail, type PodRow } from './common';

export type ReleaseReason = 'dangling' | 'inactive' | 'unpointed';
export type ReleaseOutcome = 'released' | 'deferred' | 'skipped';

const LOCKED = ['suspended', 'deleting'];
const ABUSE = 'abuse@podu.dev';
const SB_REASON = 'Google Safe Browsing flagged where this pod points.';

export async function releasePod(deps: Deps, pod: PodRow, reason: ReleaseReason): Promise<ReleaseOutcome> {
  if (LOCKED.includes(pod.status)) return 'skipped';
  const now = clockOf(deps);
  const claimed = await deps.db.transaction(async (tx) => {
    const [row] = await tx
      .select({ records: pods.records, dnsError: pods.dnsError })
      .from(pods)
      .where(and(eq(pods.id, pod.id), eq(pods.status, pod.status), reason === 'unpointed' ? lte(pods.reservedUntil, now) : undefined))
      .for('update');
    if (!row) return null;
    await tx.update(pods).set({ status: 'deleting', dnsError: null, updatedAt: now }).where(eq(pods.id, pod.id));
    await dropDdnsToken(tx, pod.id);
    await tx.insert(auditLog).values({ userId: null, actor: 'system', action: 'release', podName: pod.name, before: { records: row.records, reason }, after: null, createdAt: now });
    return row;
  });
  if (!claimed) return 'skipped';

  let outcome: ReleaseOutcome = 'released';
  await removePodSharedTxt(deps, pod.id);
  try {
    if (!unpublished({ ...pod, records: claimed.records, dnsError: claimed.dnsError })) await deps.dns.deletePod(pod.id);
    await deps.db.delete(pods).where(and(eq(pods.id, pod.id), eq(pods.status, 'deleting')));
  } catch (e) {
    if (!(e instanceof DnsError)) throw e;
    await deps.db.update(pods).set({ dnsError: e.message, updatedAt: now }).where(and(eq(pods.id, pod.id), eq(pods.status, 'deleting')));
    outcome = 'deferred';
  }
  const pending = outcome === 'deferred';
  const mail = reason === 'unpointed' ? reserveReleased(pod.name, { pending }) : podReleased(pod.name, reason, { pending });
  await notifyUser(deps, await ownerEmail(deps, pod.userId), mail);
  return outcome;
}

export async function suspendForSafeBrowsing(deps: Deps, pod: PodRow, target: string, lastScan?: LastScan): Promise<boolean> {
  const now = clockOf(deps);
  const at = now.getTime() < pod.createdAt.getTime() ? pod.createdAt : now;
  const done = await deps.db.transaction(async (tx) => {
    const [row] = await tx
      .update(pods)
      .set({ status: 'suspended', updatedAt: now, ...(lastScan ? { lastScan } : {}) })
      .where(and(eq(pods.id, pod.id), notInArray(pods.status, LOCKED)))
      .returning({ host: pods.host, records: pods.records });
    if (!row) return false;
    await dropDdnsToken(tx, pod.id);
    await tx.insert(auditLog).values({ userId: null, actor: 'system', action: 'takedown', podName: pod.name, before: { host: row.host, records: row.records }, after: { reason: 'safe_browsing' }, createdAt: at });
    return true;
  });
  if (!done) return false;
  await removePodSharedTxt(deps, pod.id);
  try {
    await deps.dns.deletePod(pod.id);
  } catch (e) {
    if (!(e instanceof DnsError)) throw e;
    logFailure('Safe Browsing suspension: DNS delete failed, left for the sync', e);
  }
  await notifyUser(deps, await ownerEmail(deps, pod.userId), podTakenDown(pod.name, SB_REASON), ABUSE);
  await notifyAdmin(deps, adminSafeBrowsing(pod.name, target));
  return true;
}
