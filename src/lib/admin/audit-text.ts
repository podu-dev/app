/**
 * Audit rows in plain words for Admin (the Audit log and a pod's page). Pure, no database: the caller passes the
 * logins it looked up. Pod lines reuse the owner-facing Activity wording (src/lib/pods/activity.ts) about "it", the
 * pod in the Target column; admin notes are added because admins wrote them. Never prints raw JSON, provider errors,
 * tokens or email addresses: every line is built from fixed words, pod names, logins, record values and admin notes.
 */
import type { BadgeTone } from '@/components/ui/badge';
import { PROVIDER_LABELS } from '@/lib/auth/provider-ids';
import { describeActivity } from '@/lib/pods/activity';
import type { AuditRow } from './audit';

export const AUDIT_GROUPS = [
  { id: 'claims', label: 'Claims and names', actions: ['claim', 'name_request', 'name_approve', 'name_reject'] },
  { id: 'records', label: 'Records', actions: ['update', 'update_failed', 'ddns_on', 'ddns_off', 'shared_txt_add', 'shared_txt_add_failed', 'shared_txt_remove', 'shared_txt_expire'] },
  { id: 'releases', label: 'Releases and reminders', actions: ['delete', 'delete_failed', 'release', 'reserve_reminder'] },
  { id: 'moderation', label: 'Take downs and reports', actions: ['takedown', 'restore', 'restore_failed', 'report_dismiss'] },
  { id: 'users', label: 'Users, limits and bans', actions: ['ban', 'unban', 'set_limit', 'user_delete', 'admin_sign_in'] },
  {
    id: 'requests',
    label: 'Nameserver and email requests',
    actions: ['ns_request', 'ns_approve', 'ns_approve_failed', 'ns_reject', 'mx_request', 'mx_approve', 'mx_approve_failed', 'mx_reject'],
  },
  { id: 'dns', label: 'DNS', actions: ['resync', 'sync_cap'] },
  { id: 'reserved', label: 'Reserved names', actions: ['reserved_add', 'reserved_remove'] },
  { id: 'email', label: 'Email', actions: ['mail_connect', 'mail_connect_refused', 'mail_disconnect', 'mail_needs_reconnect', 'mail_test'] },
  { id: 'announcements', label: 'Announcements', actions: ['announcement_create', 'announcement_update', 'announcement_on', 'announcement_off', 'announcement_delete'] },
] as const;
export type AuditGroupId = (typeof AUDIT_GROUPS)[number]['id'];
export const groupOf = (id: AuditGroupId) => AUDIT_GROUPS.find((g) => g.id === id)!;

/** The short kind word on each row's badge, and its tone (failures warn, take downs and bans are bad). */
const KIND: Record<string, { word: string; tone?: BadgeTone }> = {
  claim: { word: 'Claim' },
  name_request: { word: 'Name request' },
  name_approve: { word: 'Name request' },
  name_reject: { word: 'Name request' },
  update: { word: 'Records' },
  update_failed: { word: 'Records', tone: 'warn' },
  ddns_on: { word: 'Records' },
  ddns_off: { word: 'Records' },
  shared_txt_add: { word: 'Verification' },
  shared_txt_add_failed: { word: 'Verification', tone: 'warn' },
  shared_txt_remove: { word: 'Verification' },
  shared_txt_expire: { word: 'Verification' },
  delete: { word: 'Release' },
  delete_failed: { word: 'Release', tone: 'warn' },
  release: { word: 'Release' },
  reserve_reminder: { word: 'Reminder' },
  takedown: { word: 'Take down', tone: 'bad' },
  restore: { word: 'Restore' },
  restore_failed: { word: 'Restore', tone: 'warn' },
  report_dismiss: { word: 'Report' },
  ban: { word: 'Ban', tone: 'bad' },
  unban: { word: 'Unban' },
  set_limit: { word: 'Pod limit' },
  user_delete: { word: 'Account' },
  admin_sign_in: { word: 'Admin sign-in', tone: 'warn' },
  notify_settings: { word: 'Email settings' },
  ns_request: { word: 'Nameservers' },
  ns_approve: { word: 'Nameservers' },
  ns_approve_failed: { word: 'Nameservers', tone: 'warn' },
  ns_reject: { word: 'Nameservers' },
  mx_request: { word: 'Email (MX)' },
  mx_approve: { word: 'Email (MX)' },
  mx_approve_failed: { word: 'Email (MX)', tone: 'warn' },
  mx_reject: { word: 'Email (MX)' },
  resync: { word: 'DNS' },
  sync_cap: { word: 'DNS', tone: 'warn' },
  reserved_add: { word: 'Reserved name' },
  reserved_remove: { word: 'Reserved name' },
  mail_connect: { word: 'Email' },
  mail_connect_refused: { word: 'Email', tone: 'warn' },
  mail_disconnect: { word: 'Email' },
  mail_needs_reconnect: { word: 'Email', tone: 'warn' },
  mail_test: { word: 'Email' },
  announcement_create: { word: 'Announcement' },
  announcement_update: { word: 'Announcement' },
  announcement_on: { word: 'Announcement' },
  announcement_off: { word: 'Announcement' },
  announcement_delete: { word: 'Announcement' },
};

export function auditKind(action: string): { word: string; tone: BadgeTone } {
  const k = KIND[action];
  return k ? { word: k.word, tone: k.tone ?? 'outline' } : { word: 'Other', tone: 'outline' };
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isSafeInteger(v) ? v : null);
const NOTE_MAX = 500;
/** An admin's note as a sentence tail: ` Reason: …` (capped, never empty). */
const withNote = (text: string, note: unknown, word = 'Reason') => {
  const n = str(note);
  return n ? `${text} ${word}: ${n.length > NOTE_MAX ? `${n.slice(0, NOTE_MAX)}…` : n}` : text;
};

const MAIL_OUTCOME: Record<string, string> = {
  sent: 'it went out',
  not_configured: 'mail is not set up',
  key_invalid: 'the token key is missing',
  not_connected: 'Outlook is not connected',
  needs_reconnect: 'Outlook needs a reconnect',
  send_as_denied: 'Exchange refused the From address',
  failed: 'it failed',
};
const PROVIDER_WORD: Record<string, string> = PROVIDER_LABELS;
const CATEGORY_WORD: Record<string, string> = { platform: 'platform', brand: 'brand', trust: 'trust word', country: 'country', offensive: 'offensive', generic: 'on request', technical: 'technical' };
const MATCH_WORD: Record<string, string> = { exact: 'exact name', token: 'also as a hyphen part', substring: 'anywhere in a name' };

const ANNOUNCEMENT_VERB: Record<string, string> = {
  announcement_create: 'Created',
  announcement_update: 'Edited',
  announcement_on: 'Switched on',
  announcement_off: 'Switched off',
  announcement_delete: 'Deleted',
};

/** An announcement row: the verb, the kind and the title as it was after the change (before, for a delete). */
function announcementLine(action: string, before: Record<string, unknown>, after: Record<string, unknown>): string {
  const v = action === 'announcement_delete' ? before : after;
  const kind = v.kind === 'bar' || v.kind === 'popup' ? v.kind : null;
  const title = str(v.title);
  const verb = ANNOUNCEMENT_VERB[action];
  return kind && title ? `${verb} the ${kind} "${title}".` : `${verb} an announcement.`;
}

/** The user a row is about: "@login", or "a deleted account" when the row's user is gone. */
const userOf = (v: Record<string, unknown>, logins: ReadonlyMap<number, string>) => {
  const id = num(v.user);
  if (id === null) return 'a user';
  const login = logins.get(id);
  return login ? `@${login}` : 'a deleted account';
};

/** Rows that aren't about a pod, or that need the admin's note. Null falls through to the Activity wording. */
function adminText(r: AuditRow, logins: ReadonlyMap<number, string>): string | null {
  const before = obj(r.before);
  const after = obj(r.after);
  switch (r.action) {
    case 'ban': {
      const pods = Array.isArray(after.pods) ? after.pods.length : 0;
      return withNote(`Banned ${userOf(after, logins)} and took down ${pods === 1 ? '1 pod' : `${pods} pods`}.`, after.note);
    }
    case 'unban':
      return withNote(`Lifted the ban on ${userOf(after, logins)}.`, after.note);
    case 'set_limit': {
      const limit = num(after.podLimit);
      const was = num(before.podLimit);
      const now = limit === null ? 'the default' : String(limit);
      return withNote(`Set the pod limit of ${userOf(after, logins)} to ${now} (was ${was === null ? 'the default' : was}).`, after.reason);
    }
    case 'user_delete':
      return r.actor === 'self' ? 'The user deleted their own account.' : withNote('Deleted an account with no pods.', after.note);
    case 'admin_sign_in': {
      const provider = PROVIDER_WORD[str(after.provider) ?? ''] ?? 'a provider';
      const opened = `Opened an admin session, signed in with ${provider}.`;
      return after.twoFactor === 'not_reported' ? `${opened} ${provider} did not report two-factor status.` : opened;
    }
    case 'notify_settings': {
      const on = after.notifyHealth;
      return typeof on === 'boolean' ? `Changed email settings: health alerts ${on ? 'on' : 'off'}.` : 'Changed email settings.';
    }
    case 'reserved_add': {
      const name = str(after.name) ?? r.podName ?? 'a name';
      const reason = str(after.reason) ?? '';
      if (after.action === 'allow') return withNote(`Allowed ${name}, lifting the built-in block.`, reason);
      const category = CATEGORY_WORD[str(after.category) ?? ''];
      const match = MATCH_WORD[str(after.match) ?? ''] ?? '';
      const what = category ? `Reserved ${name} (${category}${match ? `, ${match}` : ''}).` : `Reserved ${name}${match ? ` (${match})` : ''}.`;
      return withNote(what, reason);
    }
    case 'reserved_remove':
      return withNote(`Removed the override for ${str(before.name) ?? r.podName ?? 'a name'}.`, after.note);
    case 'report_dismiss':
      return withNote(`Dismissed report ${num(after.report) ?? ''}.`.replace(' .', '.'), after.note, 'Note');
    case 'takedown': {
      const report = num(after.report);
      const base = after.reason === 'report' && report !== null ? `Taken down after report ${report}.` : null;
      return withNote(base ?? describe(r) ?? 'Taken down.', after.note);
    }
    case 'release':
      return before.reason === 'admin' ? withNote('Released by an admin.', before.note) : null;
    case 'restore':
      return withNote(after.status === 'reserved' ? 'Restored, reserved again with a fresh 14-day clock.' : 'Restored.', after.note);
    case 'name_reject':
    case 'ns_reject':
    case 'mx_reject':
      return withNote(describe(r) ?? 'Request declined.', after.note, 'Note');
    case 'name_request':
      return 'Asked for the name.';
    case 'sync_cap':
      return `The DNS sync held back ${num(after.deletes) ?? 0} deletes over the safety cap.`;
    case 'mail_connect':
      return `Connected Outlook as ${str(after.mailbox) ?? 'the mailbox'}.`;
    case 'mail_connect_refused':
      return 'An Outlook sign-in was refused: it was not the expected mailbox.';
    case 'mail_disconnect':
      return 'Disconnected Outlook. No mail goes out until it is connected again.';
    case 'mail_needs_reconnect':
      return 'Microsoft stopped accepting the Outlook sign-in. It needs a reconnect.';
    case 'mail_test':
      return `Sent a test email: ${MAIL_OUTCOME[str(after.outcome) ?? ''] ?? 'see Email'}.`;
    case 'announcement_create':
    case 'announcement_update':
    case 'announcement_on':
    case 'announcement_off':
    case 'announcement_delete':
      return announcementLine(r.action, before, after);
    default:
      return null;
  }
}

/** The Activity wording for a pod row, with every actor accepted (Admin sees all rows, never masked). */
function describe(r: AuditRow): string | null {
  const item = describeActivity({ id: r.id, userId: r.userId, actor: r.actor, action: r.action, before: r.before, after: r.after, createdAt: new Date(r.at) }, r.userId ?? -1);
  return item?.text ?? null;
}

/** One audit row in plain words. Unknown actions get their name in words ("set limit"). */
export function auditText(r: AuditRow, logins: ReadonlyMap<number, string> = new Map()): string {
  return adminText(r, logins) ?? describe(r) ?? `${r.action.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())}.`;
}

/** The thing a row is about: the pod name, the user for user actions, or null. */
export function auditTarget(r: AuditRow, logins: ReadonlyMap<number, string>): { kind: 'pod'; name: string } | { kind: 'user'; text: string } | { kind: 'none'; text: string } {
  if (r.podName && r.action !== 'reserved_add' && r.action !== 'reserved_remove') return { kind: 'pod', name: r.podName };
  if (r.action === 'reserved_add' || r.action === 'reserved_remove') return { kind: 'none', text: r.podName ?? 'Reserved names' };
  if (['ban', 'unban', 'set_limit'].includes(r.action)) return { kind: 'user', text: userOf(obj(r.after), logins) };
  if (r.action.startsWith('mail_')) return { kind: 'none', text: 'Email' };
  if (r.action === 'sync_cap') return { kind: 'none', text: 'DNS' };
  if (r.action === 'admin_sign_in') return { kind: 'none', text: 'Admin' };
  if (r.action.startsWith('announcement_')) return { kind: 'none', text: 'Announcements' };
  return { kind: 'none', text: '' };
}
