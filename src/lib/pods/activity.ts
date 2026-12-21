/**
 * A pod's Activity on its page: its audit rows in plain words, newest first. Only rows from this pod's lifetime (a
 * released name can be claimed again; the old owner's rows stay hidden). The actor is masked: the owner is "You",
 * automatic jobs "Podu", admin decisions "Podu admin". Another user's login is never shown, and neither are admin notes
 * or raw provider errors: each line is built from a fixed set of words and the pod's own record values.
 */
import { and, desc, eq, gte, inArray } from 'drizzle-orm';
import { auditLog } from '@/db/schema';
import type { Db } from '@/db/client';

export const ACTIVITY_LIMIT = 50;
export type ActivityActor = 'You' | 'Podu' | 'Podu admin';
export type ActivityItem = { id: number; at: string; actor: ActivityActor; text: string };
export type ActivityRow = { id: number; userId: number | null; actor: string; action: string; before: unknown; after: unknown; createdAt: Date };

// Written by the owner (claim, edits, delete, requests, shared values). Shown only when the row's user is the owner.
const OWNER_ACTIONS = new Set([
  'claim',
  'update',
  'update_failed',
  'ddns_on',
  'ddns_off',
  'delete',
  'delete_failed',
  'mx_request',
  'ns_request',
  'shared_txt_add',
  'shared_txt_add_failed',
  'shared_txt_remove',
]);
// Written only through the admin routes (requireAdmin): any user id on them is an admin.
const ADMIN_ACTIONS = new Set([
  'takedown',
  'restore',
  'restore_failed',
  'resync',
  'release',
  'mx_approve',
  'mx_approve_failed',
  'mx_reject',
  'ns_approve',
  'ns_approve_failed',
  'ns_reject',
  'name_approve',
]);
// Written by the crons with actor 'system'.
const SYSTEM_ACTIONS = new Set(['reserve_reminder', 'release', 'takedown', 'shared_txt_expire']);
const SHOWN = [...new Set([...OWNER_ACTIONS, ...ADMIN_ACTIONS, ...SYSTEM_ACTIONS])];

const DATE = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const SHARED_LABEL = /^_[a-z0-9-]{1,61}$/;

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

/** Where a stored record set points: its CNAME, its A addresses, or "its own nameservers". Null when it doesn't. */
function targetOf(records: unknown): string | null {
  const at = obj(obj(records)['@']);
  const cname = str(at.CNAME);
  if (cname) return cname;
  const a = Array.isArray(at.A) ? at.A.filter((x): x is string => typeof x === 'string') : [];
  if (a.length) return a.join(', ');
  return Array.isArray(at.NS) && at.NS.length ? 'its own nameservers' : null;
}

function describeUpdate(before: Record<string, unknown>, after: Record<string, unknown>, automatic: boolean): string {
  if (!('host' in after)) return 'Updated its TXT records.';
  const target = targetOf(after.records);
  if (automatic) return target ? `Automatic IP update: ${target}.` : 'Automatic IP update.';
  if (!str(before.host)) return target ? `Pointed it at ${target}.` : 'Pointed it.';
  const changed = before.host !== after.host || targetOf(before.records) !== target;
  return changed && target ? `Changed where it points: ${target}.` : 'Updated its records.';
}

const RELEASED: Record<string, string> = {
  unpointed: 'Released: it was not pointed within 14 days.',
  dangling: 'Released: its address stopped resolving for 14 days.',
  inactive: 'Released: it was not reaching a site for too long.',
  admin: 'Released by Podu.',
};
const TAKEN_DOWN: Record<string, string> = {
  report: 'Taken down after an abuse report.',
  safe_browsing: 'Taken down: Google Safe Browsing flagged it.',
  ban: 'Taken down: the account was banned.',
};

const sharedName = (v: Record<string, unknown>) => {
  const label = str(v.label);
  return label && SHARED_LABEL.test(label) ? `${label}.podu.dev` : 'a shared name';
};

function textOf(r: ActivityRow): string | null {
  const before = obj(r.before);
  const after = obj(r.after);
  switch (r.action) {
    case 'claim': {
      const until = str(after.reservedUntil);
      const when = until ? new Date(until) : null;
      return when && !Number.isNaN(when.getTime()) ? `Claimed it. Point it by ${DATE.format(when)}.` : 'Claimed it.';
    }
    case 'update':
      return describeUpdate(before, after, r.actor === 'ddns');
    case 'update_failed':
      return 'A change was refused by DNS. The earlier records were kept.';
    case 'ddns_on':
      return 'Made a new token for automatic IP updates.';
    case 'ddns_off':
      return 'Turned off automatic IP updates.';
    case 'delete':
      return 'Started releasing it.';
    case 'delete_failed':
      return 'Release stopped: it was taken down.';
    case 'reserve_reminder': {
      const n = typeof after.daysLeft === 'number' ? after.daysLeft : null;
      // The reminder's own words ("1 day left", "7 days left"), as in the email: n is which reminder, not the clock now.
      if (n === null) return 'Reminder emailed.';
      return `Reminder emailed: ${n <= 0 ? 'last day' : n === 1 ? '1 day left' : `${n} days left`} to point it.`;
    }
    case 'release':
      return RELEASED[str(before.reason) ?? ''] ?? 'Released.';
    case 'takedown':
      return TAKEN_DOWN[str(after.reason) ?? ''] ?? 'Taken down.';
    case 'restore':
      return 'Restored.';
    case 'restore_failed':
      return 'A restore was refused by DNS.';
    case 'resync':
      return after.ok === true ? 'Records sent to DNS again.' : 'Tried to send the records to DNS again.';
    case 'mx_request':
      return 'Asked for email (MX) records.';
    case 'mx_approve':
      return 'Email (MX) request approved.';
    case 'mx_approve_failed':
      return 'Email (MX) approval was refused by DNS.';
    case 'mx_reject':
      return 'Email (MX) request declined.';
    case 'ns_request':
      return 'Asked for its own nameservers.';
    case 'ns_approve':
      return 'Nameserver request approved.';
    case 'ns_approve_failed':
      return 'Nameserver approval was refused by DNS.';
    case 'ns_reject':
      return 'Nameserver request declined.';
    case 'name_approve':
      return 'Name request approved.';
    case 'shared_txt_add':
      return `Added a verification value on ${sharedName(after)}.`;
    case 'shared_txt_add_failed':
      return `A verification value on ${sharedName(after)} was refused by DNS.`;
    case 'shared_txt_remove':
      return `Removed a verification value from ${sharedName(before)}.`;
    case 'shared_txt_expire':
      return before.expired === true ? `A verification value on ${sharedName(before)} expired and was removed.` : `A verification value on ${sharedName(before)} was removed.`;
    default:
      return null;
  }
}

function actorOf(r: ActivityRow, ownerId: number): ActivityActor | null {
  if (r.userId === null || r.actor === 'system') return SYSTEM_ACTIONS.has(r.action) ? 'Podu' : null;
  if (ADMIN_ACTIONS.has(r.action)) return 'Podu admin';
  return OWNER_ACTIONS.has(r.action) && r.userId === ownerId ? 'You' : null;
}

/** One audit row as an Activity line, or null when it isn't shown (unknown action, or another user's own row). */
export function describeActivity(r: ActivityRow, ownerId: number): ActivityItem | null {
  const actor = actorOf(r, ownerId);
  const text = actor && textOf(r);
  return actor && text ? { id: r.id, at: r.createdAt.toISOString(), actor, text } : null;
}

/** The pod's Activity, newest first, at most ACTIVITY_LIMIT lines, from its own lifetime only (created_at onwards). */
export async function listPodActivity(deps: { db: Db }, pod: { name: string; userId: number; createdAt: Date }): Promise<ActivityItem[]> {
  const rows = await deps.db
    .select({ id: auditLog.id, userId: auditLog.userId, actor: auditLog.actor, action: auditLog.action, before: auditLog.before, after: auditLog.after, createdAt: auditLog.createdAt })
    .from(auditLog)
    .where(and(eq(auditLog.podName, pod.name), gte(auditLog.createdAt, pod.createdAt), inArray(auditLog.action, SHOWN)))
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    // Hidden rows (another user's) are rare; read a little more than the cap so they don't shorten the list.
    .limit(ACTIVITY_LIMIT * 2);
  return rows.flatMap((r) => describeActivity(r, pod.userId) ?? []).slice(0, ACTIVITY_LIMIT);
}
