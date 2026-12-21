/** announcements (migration 0012): the two seed rows and the table's checks. */
import { beforeAll, describe, expect, it } from 'vitest';
import { asc } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { announcements } from '@/db/schema';
import { createTestDb } from '../helpers/db';

let db: Db;
beforeAll(async () => {
  db = await createTestDb();
});

describe('announcements seed rows', () => {
  it('the migration seeds the launch bar and the launch popup, on for everyone on dash and www', async () => {
    const rows = await db.select().from(announcements).orderBy(asc(announcements.id));
    expect(rows.map(({ createdAt, updatedAt, ...r }) => (expect(createdAt).toBeInstanceOf(Date), expect(updatedAt).toEqual(createdAt), r))).toEqual([
      {
        id: 1,
        kind: 'bar',
        tone: 'info',
        title: 'Podu opens on 9 February 2027.',
        body: 'You can look around; claiming opens on launch day.',
        linkText: null,
        linkUrl: null,
        where: 'both',
        audience: 'everyone',
        enabled: true,
        startsAt: null,
        endsAt: null,
        showOnce: false,
        createdBy: 'system',
        updatedBy: 'system',
      },
      {
        id: 2,
        kind: 'popup',
        tone: 'info',
        title: 'Podu opens on 9 February 2027',
        body: 'You can look around; claiming opens on launch day.',
        linkText: null,
        linkUrl: null,
        where: 'both',
        audience: 'everyone',
        enabled: true,
        startsAt: null,
        endsAt: null,
        showOnce: true,
        createdBy: 'system',
        updatedBy: 'system',
      },
    ]);
  });
});

describe('announcements checks', () => {
  const row = (over: Partial<typeof announcements.$inferInsert> = {}) => ({ kind: 'bar' as const, title: 'Hello', ...over });
  const rejects = (over: Record<string, unknown>) => expect(db.insert(announcements).values(row(over as never))).rejects.toThrow();

  it('a minimal row takes the defaults: info, both, everyone, off, empty text', async () => {
    const [r] = await db.insert(announcements).values(row({ showOnce: false })).returning();
    expect(r).toMatchObject({ tone: 'info', where: 'both', audience: 'everyone', enabled: false, body: '', linkText: null, linkUrl: null });
  });

  it('refuses values outside the lists', async () => {
    await rejects({ kind: 'banner' });
    await rejects({ tone: 'red' });
    await rejects({ where: 'everywhere' });
    await rejects({ audience: 'friends' });
  });

  it('refuses an empty or too long title and too long text (counted in characters)', async () => {
    await rejects({ title: '' });
    await rejects({ title: 'x'.repeat(81) });
    await rejects({ body: 'y'.repeat(301) });
    await db.insert(announcements).values(row({ title: '🎉'.repeat(80), body: 'y'.repeat(300) }));
  });

  it('link: both or neither, https only, text 1 to 60 characters, address up to 500', async () => {
    await rejects({ linkText: 'Read more' });
    await rejects({ linkUrl: 'https://example.com/' });
    await rejects({ linkText: 'Go', linkUrl: 'http://example.com/' });
    await rejects({ linkText: 'Go', linkUrl: 'javascript:alert(1)' });
    await rejects({ linkText: '', linkUrl: 'https://example.com/' });
    await rejects({ linkText: 'z'.repeat(61), linkUrl: 'https://example.com/' });
    await rejects({ linkText: 'Go', linkUrl: `https://example.com/${'a'.repeat(481)}` });
    await db.insert(announcements).values(row({ linkText: 'z'.repeat(60), linkUrl: `https://example.com/${'a'.repeat(480)}` }));
  });

  it('the end must be after the start when both are set', async () => {
    const t = new Date('2027-02-09T08:00:00Z');
    await rejects({ startsAt: t, endsAt: t });
    await rejects({ startsAt: t, endsAt: new Date(t.getTime() - 60_000) });
    await db.insert(announcements).values(row({ startsAt: t, endsAt: new Date(t.getTime() + 60_000) }));
    await db.insert(announcements).values(row({ startsAt: t }));
    await db.insert(announcements).values(row({ endsAt: t }));
  });
});
