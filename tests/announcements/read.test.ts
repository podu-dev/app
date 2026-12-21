import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@/db/client';
import { announcements } from '@/db/schema';
import { activeAnnouncements, BACKOFF_MS, queryActive, READ_LIMIT_MS, readAnnouncements, resetAnnouncementsBackoff, reviveAnnouncements } from '@/lib/announcements/read';
import { createTestDb } from '../helpers/db';

const NOW = new Date('2027-03-01T12:00:00Z');
const H = 3_600_000;
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  resetAnnouncementsBackoff();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('queryActive', () => {
  let db: Db;
  beforeEach(async () => {
    db = await createTestDb();
    await db.delete(announcements);
  });

  it('enabled rows that have not ended, newest first; scheduled ones included (the start is checked when picking)', async () => {
    const base = { kind: 'bar' as const, showOnce: false };
    await db.insert(announcements).values([
      { ...base, title: 'on', enabled: true, createdAt: new Date(NOW.getTime() - 5 * H) },
      { ...base, title: 'off', enabled: false, createdAt: new Date(NOW.getTime() - 4 * H) },
      { ...base, title: 'ended', enabled: true, endsAt: NOW, createdAt: new Date(NOW.getTime() - 3 * H) },
      { ...base, title: 'ending later', enabled: true, endsAt: new Date(NOW.getTime() + H), createdAt: new Date(NOW.getTime() - 2 * H) },
      { ...base, title: 'scheduled', enabled: true, startsAt: new Date(NOW.getTime() + H), createdAt: new Date(NOW.getTime() - H) },
    ]);
    const rows = await queryActive(db, NOW);
    expect(rows.map((r) => r.title)).toEqual(['scheduled', 'ending later', 'on']);
    expect(Object.keys(rows[0]).sort()).toEqual(
      ['id', 'kind', 'tone', 'title', 'body', 'linkText', 'linkUrl', 'where', 'audience', 'enabled', 'startsAt', 'endsAt', 'showOnce', 'createdAt', 'updatedAt'].sort(),
    );
  });

  it('the migration seed rows are active', async () => {
    const fresh = await createTestDb();
    expect((await queryActive(fresh, NOW)).map((r) => [r.kind, r.title])).toEqual([
      ['popup', 'Podu opens on 9 February 2027'],
      ['bar', 'Podu opens on 9 February 2027.'],
    ]);
  });
});

describe('reviveAnnouncements', () => {
  it('turns the cache JSON back into Dates and drops anything malformed', async () => {
    const db = await createTestDb();
    const rows = await queryActive(db, NOW);
    const roundTrip = JSON.parse(JSON.stringify(rows));
    expect(typeof roundTrip[0].createdAt).toBe('string');
    expect(reviveAnnouncements(roundTrip)).toEqual(rows);
    expect(reviveAnnouncements(rows)).toEqual(rows);
    expect(reviveAnnouncements([{ ...roundTrip[0], kind: 'banner' }, { ...roundTrip[1], createdAt: 'nope' }, null, 'x'])).toEqual([]);
    expect(reviveAnnouncements({ not: 'an array' })).toEqual([]);
  });
});

describe('activeAnnouncements', () => {
  it('returns the loaded rows, revived', async () => {
    const db = await createTestDb();
    const rows = await queryActive(db, NOW);
    expect(await activeAnnouncements({ load: async () => JSON.parse(JSON.stringify(rows)) })).toEqual(rows);
    expect(warn).not.toHaveBeenCalled();
  });

  it('a database error: no announcements and one short warning, no details', async () => {
    const out = await activeAnnouncements({
      load: async () => {
        throw new Error('connect ECONNREFUSED postgres://user:secret@db.example');
      },
    });
    expect(out).toEqual([]);
    expect(warn.mock.calls).toEqual([['announcements: read failed']]);
  });

  it('a slow read: no announcements once the time limit passes, and a late failure is not left unhandled', async () => {
    vi.useFakeTimers();
    let fail!: (e: Error) => void;
    const slow = new Promise<unknown>((_, reject) => {
      fail = reject;
    });
    const p = activeAnnouncements({ load: () => slow });
    let settled = false;
    void p.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(READ_LIMIT_MS - 1);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await p).toEqual([]);
    expect(warn.mock.calls).toEqual([['announcements: read timed out']]);
    fail(new Error('late'));
    await vi.advanceTimersByTimeAsync(0);
    expect(warn.mock.calls).toHaveLength(1);
  });

  it('the limit is 1.5 s by default and can be set', async () => {
    expect(READ_LIMIT_MS).toBe(1500);
    vi.useFakeTimers();
    const p = activeAnnouncements({ load: () => new Promise(() => {}), limitMs: 10 });
    await vi.advanceTimersByTimeAsync(10);
    expect(await p).toEqual([]);
  });

  it('a fast read clears its timer', async () => {
    vi.useFakeTimers();
    await activeAnnouncements({ load: async () => [] });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('outside Next (no cache available) it still answers: no announcements, never throws', async () => {
    vi.stubEnv('DATABASE_URL', ''); // never a real database here
    expect(await activeAnnouncements()).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('readAnnouncements', () => {
  it('tells a failed or slow read (null) from an empty one ([])', async () => {
    expect(await readAnnouncements({ load: async () => [] })).toEqual([]);
    expect(
      await readAnnouncements({
        load: async () => {
          throw new Error('down');
        },
      }),
    ).toBeNull();
    resetAnnouncementsBackoff();
    expect(await readAnnouncements({ load: () => new Promise(() => {}), limitMs: 5 })).toBeNull();
    expect(warn.mock.calls).toEqual([['announcements: read failed'], ['announcements: read timed out']]);
  });
});

describe('back-off after a failed or slow read', () => {
  const fail = async () => {
    throw new Error('down');
  };

  it('is 30 s', () => {
    expect(BACKOFF_MS).toBe(30_000);
  });

  it('a failure: within 30 s null at once without reading; at 30 s it reads again', async () => {
    let t = 1_000_000;
    const clock = () => t;
    expect(await readAnnouncements({ load: fail, clock })).toBeNull();
    const load = vi.fn(async () => []);
    t += BACKOFF_MS - 1;
    vi.useFakeTimers();
    const p = readAnnouncements({ load, clock });
    expect(vi.getTimerCount()).toBe(0); // no wait for the time limit
    expect(await p).toBeNull();
    vi.useRealTimers();
    expect(load).not.toHaveBeenCalled();
    expect(await activeAnnouncements({ load, clock })).toEqual([]);
    expect(load).not.toHaveBeenCalled();
    t += 1;
    expect(await readAnnouncements({ load, clock })).toEqual([]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('a timed-out read backs off too', async () => {
    let t = 0;
    const clock = () => t;
    expect(await readAnnouncements({ load: () => new Promise(() => {}), limitMs: 5, clock })).toBeNull();
    const load = vi.fn(async () => []);
    t = BACKOFF_MS - 1;
    expect(await readAnnouncements({ load, clock })).toBeNull();
    expect(load).not.toHaveBeenCalled();
  });

  it('a success clears it: a later failure starts a new 30 s from then', async () => {
    let t = 0;
    const clock = () => t;
    await readAnnouncements({ load: fail, clock });
    t = BACKOFF_MS;
    expect(await readAnnouncements({ load: async () => [], clock })).toEqual([]);
    t = BACKOFF_MS + 1;
    const load = vi.fn(async () => []);
    expect(await readAnnouncements({ load, clock })).toEqual([]);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('the reset forgets it', async () => {
    await readAnnouncements({ load: fail, clock: () => 0 });
    resetAnnouncementsBackoff();
    const load = vi.fn(async () => []);
    expect(await readAnnouncements({ load, clock: () => 1 })).toEqual([]);
    expect(load).toHaveBeenCalledTimes(1);
  });
});
