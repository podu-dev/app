import { and, eq, lte, notInArray } from 'drizzle-orm';
import { auditLog, pods, type LastScan } from '@/db/schema';
import { DnsError } from '@/lib/dns/types';
import { notifyAdmin, notifyUser } from '@/lib/mail/notify';
import { adminSafeBrowsing, podReleased, podTakenDown, reserveReleased } from '@/lib/mail/templates';
import { unpublished, type Deps } from '@/lib/pods/service';
import { removePodSharedTxt } from '@/lib/pods/shared-sync';
import { dropDdnsToken } from '@/lib/pods/ddns-token';
import { clockOf, logFailure, ownerEmail, type PodRow } from './common';

/** unpointed: a reserved pod whose pointing clock ran out (src/lib/cron/reserve.ts). */
export type ReleaseReason = 'dangling' | 'inactive' | 'unpointed';
/** released: DNS and row gone. deferred: DNS failed, the row waits as `deleting` for the sync. skipped: not released. */
export type ReleaseOutcome = 'released' | 'deferred' | 'skipped';

const LOCKED = ['suspended', 'deleting'];
const ABUSE = 'abuse@podu.dev';
const SB_REASON = 'Google Safe Browsing flagged where this pod points.';

/**
 * Release: DNS records deleted (journal), pod row deleted, audit `release` (actor system), owner mailed.
 * The pod is first moved to `deleting` together with its audit row, and only if it still has the status the caller
 * read: an owner's edit or a takedown in between wins, and a suspended pod is never released. A DNS failure leaves
 * the `deleting` row (with dns_error) for the sync to finish. An `unpointed` release also needs the clock still run out
 * (a fresh clock given meanwhile wins), and a reserved pod with nothing in DNS costs no provider call.
 */
export async function releasePod(deps: Deps, pod: PodRow, reason: ReleaseReason): Promise<ReleaseOutcome> {
  if (LOCKED.includes(pod.status)) return 'skipped';
  const now = clockOf(deps);
  const claimed = await deps.db.transaction(async (tx) => {
    // Locked first: the records and dns_error as they were decide whether anything is in DNS.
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

/**
 * A Safe Browsing match suspends the pod at once (the takedown flow, actor system). The status change
 * and its audit row are one transaction and never touch a suspended or deleting pod. DNS removal is best effort: on
 * Spaceship the journal keeps any leftover, which the sync deletes. Mails the owner (reply-to abuse@) and the admin.
 * Returns false when the pod was already suspended or deleting.
 */
export async function suspendForSafeBrowsing(deps: Deps, pod: PodRow, target: string, lastScan?: LastScan): Promise<boolean> {
  const now = clockOf(deps);
  // The public history only shows takedowns dated within the pod's lifetime.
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
