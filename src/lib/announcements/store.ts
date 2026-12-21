import { revalidateTag } from 'next/cache';
import { desc, eq } from 'drizzle-orm';
import { announcements } from '@/db/schema';
import { adminAudit, clockOf, err, type AdminResult } from '@/lib/admin/common';
import type { Deps, SessionUser } from '@/lib/pods/service';
import { ANNOUNCEMENTS_TAG, announcementInput, type Announcement, type AnnouncementFields } from './rules';

/**
 * Admin › Announcements: list, read and change the messages. Every change runs in one transaction with its audit row
 * (before and after hold only the message's own fields), and after the commit the pages' 60 s cache is refreshed.
 */

export type AnnouncementRow = Announcement & { createdBy: string | null; updatedBy: string | null };

export type StoreDeps = Pick<Deps, 'db' | 'now'> & {
  /** Drops the cached announcements; defaults to Next's revalidateTag. */
  revalidate?: (tag: string) => void;
};

const NOT_FOUND = 'No such announcement.';

type Row = typeof announcements.$inferSelect;
const toRow = (r: Row): AnnouncementRow => ({ ...r });

/** The audit snapshot: the message's fields, dates as ISO strings. */
const snapshot = (r: AnnouncementRow) => ({
  id: r.id,
  kind: r.kind,
  tone: r.tone,
  title: r.title,
  body: r.body,
  linkText: r.linkText,
  linkUrl: r.linkUrl,
  where: r.where,
  audience: r.audience,
  enabled: r.enabled,
  startsAt: r.startsAt?.toISOString() ?? null,
  endsAt: r.endsAt?.toISOString() ?? null,
  showOnce: r.showOnce,
});

/**
 * Refreshes the cache after a commit. A failure (no Next request around the call) is logged, never thrown: the write
 * is already saved, and the cache expires by itself within 60 s.
 */
function refresh(deps: StoreDeps) {
  try {
    (deps.revalidate ?? revalidateTag)(ANNOUNCEMENTS_TAG);
  } catch {
    console.warn('announcements: cache refresh failed');
  }
}

function parse(raw: unknown): { fields: AnnouncementFields } | ReturnType<typeof err> {
  const r = announcementInput.safeParse(raw);
  return r.success ? { fields: r.data } : err(400, r.error.issues[0]?.message ?? 'Check the form.');
}

/** Every message, newest first (created time, then id). */
export async function listAnnouncements(deps: Pick<Deps, 'db'>): Promise<AnnouncementRow[]> {
  const rows = await deps.db.select().from(announcements).orderBy(desc(announcements.createdAt), desc(announcements.id));
  return rows.map(toRow);
}

export async function getAnnouncement(deps: Pick<Deps, 'db'>, id: number): Promise<AnnouncementRow | null> {
  const [r] = await deps.db.select().from(announcements).where(eq(announcements.id, id));
  return r ? toRow(r) : null;
}

type Saved = AdminResult<{ announcement: AnnouncementRow }>;

/** A new message from the admin form. */
export async function createAnnouncement(deps: StoreDeps, admin: SessionUser, raw: unknown): Promise<Saved> {
  const p = parse(raw);
  if ('ok' in p) return p;
  const now = clockOf(deps);
  const saved = await deps.db.transaction(async (tx) => {
    const [r] = await tx
      .insert(announcements)
      .values({ ...p.fields, createdAt: now, updatedAt: now, createdBy: admin.login, updatedBy: admin.login })
      .returning();
    const row = toRow(r);
    await adminAudit(tx, now, admin, 'announcement_create', null, null, snapshot(row));
    return row;
  });
  refresh(deps);
  return { ok: true, announcement: saved };
}

const sameTime = (a: Date | null, b: Date | null) => (a?.getTime() ?? null) === (b?.getTime() ?? null);

/** True when what a visitor sees changed (anything but on/off). */
function contentChanged(a: AnnouncementRow, f: AnnouncementFields): boolean {
  return (
    a.kind !== f.kind ||
    a.tone !== f.tone ||
    a.title !== f.title ||
    a.body !== f.body ||
    a.linkText !== f.linkText ||
    a.linkUrl !== f.linkUrl ||
    a.where !== f.where ||
    a.audience !== f.audience ||
    a.showOnce !== f.showOnce ||
    !sameTime(a.startsAt, f.startsAt) ||
    !sameTime(a.endsAt, f.endsAt)
  );
}

/**
 * A full edit from the admin form. When the message itself changes, updated time and editor move on (so a show-once
 * popup shows once more); a change of on/off alone keeps them. Nothing changed: ok, no audit row.
 */
export async function updateAnnouncement(deps: StoreDeps, admin: SessionUser, id: number, raw: unknown): Promise<Saved> {
  const p = parse(raw);
  if ('ok' in p) return p;
  const now = clockOf(deps);
  const out = await deps.db.transaction(async (tx): Promise<Saved & { wrote?: boolean }> => {
    const [cur] = await tx.select().from(announcements).where(eq(announcements.id, id)).for('update');
    if (!cur) return err(404, NOT_FOUND);
    const before = toRow(cur);
    const content = contentChanged(before, p.fields);
    if (!content && before.enabled === p.fields.enabled) return { ok: true, announcement: before };
    const [r] = await tx
      .update(announcements)
      .set({ ...p.fields, ...(content ? { updatedAt: now, updatedBy: admin.login } : {}) })
      .where(eq(announcements.id, id))
      .returning();
    const row = toRow(r);
    await adminAudit(tx, now, admin, 'announcement_update', null, snapshot(before), snapshot(row));
    return { ok: true, announcement: row, wrote: true };
  });
  if (!out.ok) return out;
  const { wrote, ...result } = out;
  if (wrote) refresh(deps);
  return result;
}

/** The list's on/off switch. Keeps the updated time (switching is not an edit). Already so: ok, no audit row. */
export async function setAnnouncementEnabled(deps: StoreDeps, admin: SessionUser, id: number, enabled: boolean): Promise<Saved> {
  const now = clockOf(deps);
  const out = await deps.db.transaction(async (tx): Promise<Saved & { wrote?: boolean }> => {
    const [cur] = await tx.select().from(announcements).where(eq(announcements.id, id)).for('update');
    if (!cur) return err(404, NOT_FOUND);
    const before = toRow(cur);
    if (before.enabled === enabled) return { ok: true, announcement: before };
    const [r] = await tx.update(announcements).set({ enabled }).where(eq(announcements.id, id)).returning();
    const row = toRow(r);
    await adminAudit(tx, now, admin, enabled ? 'announcement_on' : 'announcement_off', null, snapshot(before), snapshot(row));
    return { ok: true, announcement: row, wrote: true };
  });
  if (!out.ok) return out;
  const { wrote, ...result } = out;
  if (wrote) refresh(deps);
  return result;
}

/** Deletes a message; the audit row keeps what it said. */
export async function deleteAnnouncement(deps: StoreDeps, admin: SessionUser, id: number): Promise<AdminResult> {
  const now = clockOf(deps);
  const out = await deps.db.transaction(async (tx): Promise<AdminResult> => {
    const [gone] = await tx.delete(announcements).where(eq(announcements.id, id)).returning();
    if (!gone) return err(404, NOT_FOUND);
    await adminAudit(tx, now, admin, 'announcement_delete', null, snapshot(toRow(gone)), null);
    return { ok: true };
  });
  if (out.ok) refresh(deps);
  return out;
}
