import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@/db/client';
import { announcements } from '@/db/schema';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { createTestDb } from '../helpers/db';

const h = vi.hoisted(() => ({
  deps: null as unknown,
  now: new Date('2027-03-01T12:00:00.000Z'),
  sessionReads: 0,
  load: null as null | (() => Promise<unknown>),
}));
// The endpoint must never read the session.
vi.mock('@/auth', () => ({
  auth: async () => {
    h.sessionReads++;
    throw new Error('session read');
  },
}));
vi.mock('@/lib/deps', () => ({ getDeps: () => h.deps }));
// The real read (time limit, failure handling), loading from the test database instead of the Next cache.
vi.mock('@/lib/announcements/read', async (orig) => {
  const m = await orig<typeof import('@/lib/announcements/read')>();
  return { ...m, readAnnouncements: (o: Parameters<typeof m.readAnnouncements>[0] = {}) => m.readAnnouncements({ load: () => h.load!(), ...o }) };
});

import * as ROUTE from '@/app/api/announcements/route';
import { queryActive, resetAnnouncementsBackoff } from '@/lib/announcements/read';
import { config as middlewareConfig } from '@/middleware';

const DASH = 'https://dash.podu.dev';
const WWW = 'https://www.podu.dev';
const CACHE = 'public, max-age=60, s-maxage=60, stale-while-revalidate=300';
const FIELDS = ['id', 'kind', 'tone', 'title', 'body', 'linkText', 'linkUrl', 'showOnce', 'version'].sort();
const H = 3_600_000;
const ago = (hours: number) => new Date(h.now.getTime() - hours * H);
let db: Db;

const get = (query = '?site=www', origin: string | null = WWW, method = 'GET') =>
  new Request(`${DASH}/api/announcements${query}`, { method, headers: origin ? { origin } : {} });
const body = async (r: Response) => (await r.json()) as { bar: Record<string, unknown> | null; popup: Record<string, unknown> | null };

type Row = typeof announcements.$inferInsert;
const base: Row = { kind: 'bar', tone: 'info', title: 't', body: '', where: 'both', audience: 'everyone', enabled: true, showOnce: false };
async function rows(list: Partial<Row>[]) {
  await db.delete(announcements);
  if (list.length) await db.insert(announcements).values(list.map((r) => ({ ...base, ...r })));
}

beforeEach(async () => {
  resetAnnouncementsBackoff();
  db = await createTestDb();
  h.deps = { db, dns: new FakeDnsProvider(), now: () => h.now };
  h.load = () => queryActive(db, h.now);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('GET /api/announcements?site=www', () => {
  it('the seed bar and popup, with only the public fields; version is the updated time in ms; public cache; CORS for www', async () => {
    const r = await ROUTE.GET(get());
    expect(r.status).toBe(200);
    const b = await body(r);
    expect(Object.keys(b).sort()).toEqual(['bar', 'popup']);
    expect(Object.keys(b.bar!).sort()).toEqual(FIELDS);
    expect(Object.keys(b.popup!).sort()).toEqual(FIELDS);
    expect(b.bar).toMatchObject({ kind: 'bar', tone: 'info', title: 'Podu opens on 9 February 2027.', body: 'You can look around; claiming opens on launch day.', linkText: null, linkUrl: null, showOnce: false });
    expect(b.popup).toMatchObject({ kind: 'popup', title: 'Podu opens on 9 February 2027', showOnce: true });
    const [seedBar] = await db.select().from(announcements).where((await import('drizzle-orm')).eq(announcements.kind, 'bar'));
    expect(b.bar!.version).toBe(seedBar.updatedAt.getTime());
    expect(b.bar!.id).toBe(seedBar.id);
    expect(r.headers.get('cache-control')).toBe(CACHE);
    expect(r.headers.get('access-control-allow-origin')).toBe(WWW);
    expect(r.headers.get('access-control-allow-credentials')).toBeNull();
    expect(r.headers.get('vary')).toContain('Origin');
    expect(r.headers.get('set-cookie')).toBeNull();
  });

  it('never shows signed-in, admin-only or dashboard-only messages, even when they are newer', async () => {
    await rows([
      { title: 'for everyone on www', where: 'www', createdAt: ago(10) },
      { title: 'signed in only', audience: 'signed_in', createdAt: ago(3) },
      { title: 'admins only', audience: 'admins', createdAt: ago(2) },
      { title: 'dash only', where: 'dash', createdAt: ago(1) },
      { kind: 'popup', title: 'admin popup', audience: 'admins', showOnce: true, createdAt: ago(1) },
    ]);
    const r = await ROUTE.GET(get());
    const text = JSON.stringify(await body(r));
    expect(JSON.parse(text).bar.title).toBe('for everyone on www');
    expect(JSON.parse(text).popup).toBeNull();
    for (const leak of ['signed in only', 'admins only', 'dash only', 'admin popup', 'audience', 'where', 'createdBy', 'enabled']) expect(text).not.toContain(leak);
  });

  it('off, ended and scheduled messages are hidden; the newest showing one of each kind wins', async () => {
    await rows([
      { title: 'older bar', createdAt: ago(5) },
      { title: 'newest bar', createdAt: ago(4) },
      { title: 'off bar', enabled: false, createdAt: ago(1) },
      { title: 'ended bar', endsAt: ago(1), createdAt: ago(1) },
      { title: 'scheduled bar', startsAt: new Date(h.now.getTime() + H), createdAt: ago(1) },
      { kind: 'popup', title: 'older popup', where: 'www', createdAt: ago(3) },
      { kind: 'popup', title: 'newest popup', tone: 'warning', linkText: 'Read more', linkUrl: 'https://www.podu.dev/rules', createdAt: ago(2) },
    ]);
    const b = await body(await ROUTE.GET(get()));
    expect(b.bar!.title).toBe('newest bar');
    expect(b.popup).toMatchObject({ title: 'newest popup', tone: 'warning', linkText: 'Read more', linkUrl: 'https://www.podu.dev/rules', showOnce: false });
  });

  it('nothing to show: both null, still cached', async () => {
    await rows([]);
    const r = await ROUTE.GET(get());
    expect(await body(r)).toEqual({ bar: null, popup: null });
    expect(r.headers.get('cache-control')).toBe(CACHE);
  });

  it.each(['', '?site=dash', '?site=', '?site=WWW', '?site=www&site=dash', '?other=www'])('400 no-store for %j', async (q) => {
    const r = await ROUTE.GET(get(q));
    expect(r.status).toBe(400);
    expect(await r.json()).toEqual({ error: expect.any(String) });
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.headers.get('access-control-allow-origin')).toBe(WWW);
    expect(r.headers.get('vary')).toContain('Origin');
  });

  it('a failed read is never an error on www: 200 with nulls, not cached, nothing secret logged', async () => {
    h.load = async () => {
      throw new Error('connect ECONNREFUSED postgres://user:secret@db.example');
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = await ROUTE.GET(get());
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ bar: null, popup: null });
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.headers.get('access-control-allow-origin')).toBe(WWW);
    expect(JSON.stringify([...warn.mock.calls, ...err.mock.calls])).not.toContain('secret');
  });

  it('a read slower than the limit answers when the limit passes: 200 with nulls, not cached', async () => {
    h.load = () => new Promise(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.useFakeTimers();
    try {
      const p = ROUTE.GET(get());
      await vi.advanceTimersByTimeAsync(1500);
      const r = await p;
      expect(r.status).toBe(200);
      expect(await r.json()).toEqual({ bar: null, popup: null });
      expect(r.headers.get('cache-control')).toBe('no-store');
    } finally {
      vi.useRealTimers();
    }
  });

  it('after a failed read, the next requests answer nulls at once without reading, then read again once the database is back and the back-off has passed', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    let calls = 0;
    h.load = async () => {
      calls++;
      throw new Error('down');
    };
    expect(await (await ROUTE.GET(get())).json()).toEqual({ bar: null, popup: null });
    expect(calls).toBe(1);
    h.load = async () => {
      calls++;
      return queryActive(db, h.now);
    };
    const again = await ROUTE.GET(get());
    expect(again.headers.get('cache-control')).toBe('no-store');
    expect(await again.json()).toEqual({ bar: null, popup: null });
    expect(calls).toBe(1);
    resetAnnouncementsBackoff();
    expect((await body(await ROUTE.GET(get()))).bar!.title).toBe('Podu opens on 9 February 2027.');
    expect(calls).toBe(2);
  });

  it('dependencies that cannot be built: 200 with nulls, no-store', async () => {
    h.deps = null;
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const r = await ROUTE.GET(get());
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ bar: null, popup: null });
    expect(r.headers.get('cache-control')).toBe('no-store');
  });

  it('in production every answer allows www, whatever the Origin', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    for (const origin of [WWW, null, 'https://evil.example']) {
      const r = await ROUTE.GET(get('?site=www', origin));
      expect(r.headers.get('access-control-allow-origin'), String(origin)).toBe(WWW);
      expect(r.headers.get('access-control-allow-credentials'), String(origin)).toBeNull();
    }
  });

  it('outside production another origin gets no CORS header', async () => {
    expect((await ROUTE.GET(get('?site=www', 'https://evil.example'))).headers.get('access-control-allow-origin')).toBeNull();
  });

  it('OPTIONS allows GET for www only; other methods are 405', async () => {
    const r = await ROUTE.OPTIONS(get('?site=www', WWW, 'OPTIONS'));
    expect(r.status).toBe(204);
    expect(r.headers.get('access-control-allow-origin')).toBe(WWW);
    expect((await ROUTE.OPTIONS(get('?site=www', 'https://evil.example', 'OPTIONS'))).headers.get('access-control-allow-origin')).toBeNull();
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) expect((await ROUTE[m]()).status).toBe(405);
  });

  it('never reads the session, and the middleware does not run on it', async () => {
    await ROUTE.GET(get());
    expect(h.sessionReads).toBe(0);
    for (const m of middlewareConfig.matcher) expect(m.startsWith('/api')).toBe(false);
  });
});
