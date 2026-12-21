import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest';
import { createTestDb } from '../helpers/db';
import type { Db } from '@/db/client';

const h = vi.hoisted(() => ({ deps: null as unknown, getDeps: null as null | (() => unknown) }));
vi.mock('@/auth', () => ({ auth: async () => null }));
vi.mock('@/lib/deps', () => ({ getDeps: () => (h.getDeps ? h.getDeps() : h.deps) }));

import { GET as HEALTH } from '@/app/api/health/route';
import { HEALTH_CACHE_MS, databaseUp, resetHealthCache } from '@/lib/health';

let db: Db;

beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(() => {
  resetHealthCache();
  h.deps = { db };
  h.getDeps = null;
});

const failingDb = (err: Error) => ({ execute: vi.fn(async () => Promise.reject(err)) }) as unknown as Db;

describe('GET /api/health', () => {
  it('200 { ok: true } with no-store when the database answers', async () => {
    const r = await HEALTH();
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(await r.json()).toEqual({ ok: true });
  });

  it('503 { ok: false } with no details when the database fails', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.deps = { db: failingDb(Object.assign(new Error('connect to postgres://user:pw@db.example.test failed'), { code: 'ECONNREFUSED' })) };
    const r = await HEALTH();
    expect(r.status).toBe(503);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(await r.text()).toBe('{"ok":false}');
    // Logged: the class and code only, never the message.
    expect(JSON.stringify(spy.mock.calls)).not.toContain('pw@');
    expect(JSON.stringify(spy.mock.calls)).toContain('ECONNREFUSED');
    spy.mockRestore();
  });

  it('503 { ok: false } when the database is not configured (getDeps throws)', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.getDeps = () => {
      throw new Error('DATABASE_URL is not set');
    };
    const r = await HEALTH();
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ ok: false });
    spy.mockRestore();
  });
});

describe('databaseUp: no amplification', () => {
  it('pings at most once per HEALTH_CACHE_MS; concurrent calls share one ping', async () => {
    const execute = vi.fn(async () => ({ rows: [] }));
    const fake = { execute } as unknown as Db;
    const t0 = 1_000_000;
    const all = await Promise.all(Array.from({ length: 50 }, () => databaseUp(() => fake, t0)));
    expect(all.every(Boolean)).toBe(true);
    expect(execute).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 20; i++) await databaseUp(() => fake, t0 + HEALTH_CACHE_MS - 1);
    expect(execute).toHaveBeenCalledTimes(1);
    await databaseUp(() => fake, t0 + HEALTH_CACHE_MS);
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it('a hung database counts as down after the timeout', async () => {
    vi.useFakeTimers();
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const hung = { execute: () => new Promise(() => {}) } as unknown as Db;
      const p = databaseUp(() => hung, 5);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await p).toBe(false);
    } finally {
      spy.mockRestore();
      vi.useRealTimers();
    }
  });
});
