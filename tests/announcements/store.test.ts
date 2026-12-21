import { beforeEach, describe, expect, it, vi } from 'vitest';
import { asc, eq, sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { announcements, auditLog } from '@/db/schema';
import {
  createAnnouncement,
  deleteAnnouncement,
  getAnnouncement,
  listAnnouncements,
  setAnnouncementEnabled,
  updateAnnouncement,
  type StoreDeps,
} from '@/lib/announcements/store';
import { seenKey } from '@/lib/announcements/rules';
import { auditKind, auditTarget, auditText } from '@/lib/admin/audit-text';
import { createTestDb } from '../helpers/db';

const ADMIN = { id: 1, login: 'boss' };
const T0 = new Date('2027-03-01T12:00:00Z');
let db: Db;
let clock: Date;
let revalidate: ReturnType<typeof vi.fn<(tag: string) => void>>;
let deps: StoreDeps;

const form = (over: Record<string, unknown> = {}) => ({
  kind: 'popup',
  tone: 'warning',
  title: 'Planned maintenance',
  body: 'Short pause on Sunday.',
  linkText: 'Details',
  linkUrl: 'https://www.podu.dev/status',
  where: 'dash',
  audience: 'admins',
  enabled: false,
  startsAt: '2027-03-05T08:00',
  endsAt: '2027-03-05T10:00',
  showOnce: true,
  ...over,
});
const audits = () => db.select().from(auditLog).orderBy(asc(auditLog.id));

beforeEach(async () => {
  db = await createTestDb();
  await db.delete(announcements); // drop the migration's seed rows; the seed is tested in tests/db
  clock = T0;
  revalidate = vi.fn<(tag: string) => void>();
  deps = { db, now: () => clock, revalidate };
});

describe('createAnnouncement', () => {
  it('stores the parsed form, records who and when, writes one audit row and refreshes the cache', async () => {
    const r = await createAnnouncement(deps, ADMIN, form());
    if (!r.ok) throw new Error(r.error);
    expect(r.announcement).toMatchObject({
      kind: 'popup',
      tone: 'warning',
      title: 'Planned maintenance',
      linkUrl: 'https://www.podu.dev/status',
      where: 'dash',
      audience: 'admins',
      enabled: false,
      startsAt: new Date('2027-03-05T08:00:00Z'),
      endsAt: new Date('2027-03-05T10:00:00Z'),
      showOnce: true,
      createdAt: T0,
      updatedAt: T0,
      createdBy: 'boss',
      updatedBy: 'boss',
    });
    expect(await getAnnouncement(deps, r.announcement.id)).toEqual(r.announcement);

    const [a] = await audits();
    expect(a).toMatchObject({ userId: 1, actor: '@boss', action: 'announcement_create', podName: null, before: null, createdAt: T0 });
    expect(a.after).toEqual({
      id: r.announcement.id,
      kind: 'popup',
      tone: 'warning',
      title: 'Planned maintenance',
      body: 'Short pause on Sunday.',
      linkText: 'Details',
      linkUrl: 'https://www.podu.dev/status',
      where: 'dash',
      audience: 'admins',
      enabled: false,
      startsAt: '2027-03-05T08:00:00.000Z',
      endsAt: '2027-03-05T10:00:00.000Z',
      showOnce: true,
    });
    expect(revalidate).toHaveBeenCalledTimes(1);
    expect(revalidate).toHaveBeenCalledWith('announcements');
  });

  it('an invalid form: 400 with the first message, nothing written, no refresh', async () => {
    expect(await createAnnouncement(deps, ADMIN, form({ linkUrl: 'http://example.com' }))).toEqual({ ok: false, status: 400, error: 'Use a full address that starts with https://.' });
    expect(await createAnnouncement(deps, ADMIN, form({ title: '' }))).toEqual({ ok: false, status: 400, error: 'Write a title of 1 to 80 characters.' });
    expect(await createAnnouncement(deps, ADMIN, null)).toMatchObject({ ok: false, status: 400 });
    expect(await db.select().from(announcements)).toEqual([]);
    expect(await audits()).toEqual([]);
    expect(revalidate).not.toHaveBeenCalled();
  });

  it('a bar is stored with show once off', async () => {
    const r = await createAnnouncement(deps, ADMIN, form({ kind: 'bar', showOnce: true }));
    expect(r.ok && r.announcement.showOnce).toBe(false);
  });

  it('a failed audit write rolls the insert back and does not refresh', async () => {
    await db.execute(sql`create function fail_audit() returns trigger language plpgsql as $$ begin raise exception 'audit down'; end $$`);
    await db.execute(sql`create trigger fail_audit before insert on audit_log for each row execute function fail_audit()`);
    await expect(createAnnouncement(deps, ADMIN, form())).rejects.toThrow();
    expect(await db.select().from(announcements)).toEqual([]);
    expect(revalidate).not.toHaveBeenCalled();
  });
});

describe('listAnnouncements', () => {
  it('newest first, by created time then id', async () => {
    const ids: number[] = [];
    for (const [i, at] of ['2027-03-01T10:00:00Z', '2027-03-01T12:00:00Z', '2027-03-01T12:00:00Z', '2027-03-01T11:00:00Z'].entries()) {
      clock = new Date(at);
      const r = await createAnnouncement(deps, ADMIN, form({ title: `M${i}` }));
      if (!r.ok) throw new Error(r.error);
      ids.push(r.announcement.id);
    }
    expect((await listAnnouncements(deps)).map((a) => a.title)).toEqual(['M2', 'M1', 'M3', 'M0']);
  });

  it('getAnnouncement: null for an unknown id', async () => {
    expect(await getAnnouncement(deps, 999)).toBeNull();
  });
});

describe('updateAnnouncement', () => {
  it('a full edit: new text, new updated time and editor, audit with before and after, cache refreshed; the show-once key changes', async () => {
    const c = await createAnnouncement(deps, ADMIN, form());
    if (!c.ok) throw new Error(c.error);
    clock = new Date('2027-03-02T09:00:00Z');
    const editor = { id: 2, login: 'helper' };
    const r = await updateAnnouncement(deps, editor, c.announcement.id, form({ title: 'Maintenance moved', linkText: '', linkUrl: '' }));
    if (!r.ok) throw new Error(r.error);
    expect(r.announcement).toMatchObject({ title: 'Maintenance moved', linkText: null, linkUrl: null, createdAt: T0, createdBy: 'boss', updatedAt: clock, updatedBy: 'helper' });
    expect(seenKey(r.announcement)).not.toBe(seenKey(c.announcement));

    const [, a] = await audits();
    expect(a).toMatchObject({ userId: 2, actor: '@helper', action: 'announcement_update', createdAt: clock });
    expect(a.before).toMatchObject({ title: 'Planned maintenance', linkText: 'Details' });
    expect(a.after).toMatchObject({ title: 'Maintenance moved', linkText: null, linkUrl: null });
    expect(revalidate).toHaveBeenCalledTimes(2);
  });

  it('saving with nothing changed writes no audit row and keeps the updated time (a seen popup stays closed)', async () => {
    const c = await createAnnouncement(deps, ADMIN, form());
    if (!c.ok) throw new Error(c.error);
    clock = new Date('2027-03-02T09:00:00Z');
    const r = await updateAnnouncement(deps, ADMIN, c.announcement.id, form());
    expect(r.ok && r.announcement.updatedAt).toEqual(T0);
    expect((await audits()).map((x) => x.action)).toEqual(['announcement_create']);
  });

  it('changing only on or off in a full edit is audited but keeps the updated time', async () => {
    const c = await createAnnouncement(deps, ADMIN, form());
    if (!c.ok) throw new Error(c.error);
    clock = new Date('2027-03-02T09:00:00Z');
    const r = await updateAnnouncement(deps, ADMIN, c.announcement.id, form({ enabled: true }));
    expect(r.ok && r.announcement).toMatchObject({ enabled: true, updatedAt: T0 });
    expect((await audits()).map((x) => x.action)).toEqual(['announcement_create', 'announcement_update']);
  });

  it('unknown id: 404; invalid form: 400; nothing written', async () => {
    expect(await updateAnnouncement(deps, ADMIN, 999, form())).toEqual({ ok: false, status: 404, error: 'No such announcement.' });
    const c = await createAnnouncement(deps, ADMIN, form());
    if (!c.ok) throw new Error(c.error);
    expect(await updateAnnouncement(deps, ADMIN, c.announcement.id, form({ endsAt: '2027-03-05T07:00' }))).toEqual({ ok: false, status: 400, error: 'The end must be after the start.' });
    expect(await getAnnouncement(deps, c.announcement.id)).toEqual(c.announcement);
    expect(await audits()).toHaveLength(1);
  });
});

describe('setAnnouncementEnabled', () => {
  it('on and off are audited as such, keep the updated time and refresh the cache', async () => {
    const c = await createAnnouncement(deps, ADMIN, form());
    if (!c.ok) throw new Error(c.error);
    clock = new Date('2027-03-02T09:00:00Z');
    const on = await setAnnouncementEnabled(deps, ADMIN, c.announcement.id, true);
    expect(on.ok && on.announcement).toMatchObject({ enabled: true, updatedAt: T0, updatedBy: 'boss' });
    const off = await setAnnouncementEnabled(deps, ADMIN, c.announcement.id, false);
    expect(off.ok && off.announcement.enabled).toBe(false);
    const rows = await audits();
    expect(rows.map((r) => r.action)).toEqual(['announcement_create', 'announcement_on', 'announcement_off']);
    expect(rows[1].before).toMatchObject({ enabled: false, title: 'Planned maintenance' });
    expect(rows[1].after).toMatchObject({ enabled: true, title: 'Planned maintenance' });
    expect(revalidate).toHaveBeenCalledTimes(3);
  });

  it('already in that state: ok, no audit row, no refresh', async () => {
    const c = await createAnnouncement(deps, ADMIN, form({ enabled: true }));
    if (!c.ok) throw new Error(c.error);
    const r = await setAnnouncementEnabled(deps, ADMIN, c.announcement.id, true);
    expect(r.ok).toBe(true);
    expect(await audits()).toHaveLength(1);
    expect(revalidate).toHaveBeenCalledTimes(1);
  });

  it('unknown id: 404', async () => {
    expect(await setAnnouncementEnabled(deps, ADMIN, 999, true)).toEqual({ ok: false, status: 404, error: 'No such announcement.' });
  });
});

describe('deleteAnnouncement', () => {
  it('removes the row, audits it with the removed row as before, refreshes the cache', async () => {
    const c = await createAnnouncement(deps, ADMIN, form());
    if (!c.ok) throw new Error(c.error);
    expect(await deleteAnnouncement(deps, ADMIN, c.announcement.id)).toEqual({ ok: true });
    expect(await db.select().from(announcements).where(eq(announcements.id, c.announcement.id))).toEqual([]);
    const [, a] = await audits();
    expect(a).toMatchObject({ action: 'announcement_delete', after: null });
    expect(a.before).toMatchObject({ id: c.announcement.id, title: 'Planned maintenance' });
    expect(revalidate).toHaveBeenCalledTimes(2);
  });

  it('unknown id: 404, no audit', async () => {
    expect(await deleteAnnouncement(deps, ADMIN, 999)).toEqual({ ok: false, status: 404, error: 'No such announcement.' });
    expect(await audits()).toEqual([]);
  });
});

describe('cache refresh outside Next', () => {
  it('without an injected refresh, a write still succeeds (the refresh failure is only logged)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = await createAnnouncement({ db, now: () => clock }, ADMIN, form());
    expect(r.ok).toBe(true);
    // Next's revalidateTag throws without a request around it; the write stands and one short line is logged.
    expect(warn.mock.calls).toEqual([['announcements: cache refresh failed']]);
    warn.mockRestore();
  });
});

describe('audit rows in plain words', () => {
  const row = (action: string, before: unknown, after: unknown) => ({ id: 1, at: T0.toISOString(), actor: '@boss', userId: 1, action, podName: null, before, after });
  const snap = { id: 3, kind: 'popup', title: 'Planned maintenance', enabled: false };

  it('each action has a line, a kind word and the Announcements target', () => {
    expect(auditText(row('announcement_create', null, snap))).toBe('Created the popup "Planned maintenance".');
    expect(auditText(row('announcement_update', snap, { ...snap, title: 'Moved' }))).toBe('Edited the popup "Moved".');
    expect(auditText(row('announcement_on', snap, { ...snap, enabled: true }))).toBe('Switched on the popup "Planned maintenance".');
    expect(auditText(row('announcement_off', snap, snap))).toBe('Switched off the popup "Planned maintenance".');
    expect(auditText(row('announcement_delete', { ...snap, kind: 'bar' }, null))).toBe('Deleted the bar "Planned maintenance".');
    expect(auditText(row('announcement_create', null, {}))).toBe('Created an announcement.');
    for (const a of ['announcement_create', 'announcement_update', 'announcement_on', 'announcement_off', 'announcement_delete']) {
      expect(auditKind(a)).toEqual({ word: 'Announcement', tone: 'outline' });
      expect(auditTarget(row(a, snap, snap), new Map())).toEqual({ kind: 'none', text: 'Announcements' });
    }
  });
});
