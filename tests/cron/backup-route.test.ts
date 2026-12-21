import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@/db/client';
import { users } from '@/db/schema';
import { SQL } from '@/lib/backup/sql';
import { backupConfigFromEnv, backupStoreFromEnv } from '@/lib/backup/store';
import { createTestDb } from '../helpers/db';
import { FakeBackupStore } from '../helpers/backup-store';
import { mkUser } from './helpers';

const h = vi.hoisted(() => ({ deps: null as unknown, store: null as unknown }));
vi.mock('@/auth', () => ({ auth: async () => null }));
vi.mock('@/lib/deps', () => ({ getDeps: () => h.deps, backupStore: () => h.store }));

import * as route from '@/app/api/cron/backup/route';

const SECRET = 'route-test-cron-secret';
const TOKEN = 'turso-token-never-logged';
const call = (method: 'GET' | 'POST', auth?: string) =>
  route[method](new Request('https://dash.podu.dev/api/cron/backup', { method, headers: auth ? { authorization: auth } : {} }));
const netGuard = vi.fn(async () => {
  throw new Error('network call in a route test');
});
const PERSONAL = /@|example|user\d|pod\d+x|podu\.dev|alice/;
const completeYesterday = (s: FakeBackupStore) => {
  const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  s.snapshots.set(day, { day, status: 'complete', schema_version: 1, started_at: '', finished_at: '', counts: '{}', sha256: 'x', lease_owner: null, lease_until: null });
};

let db: Db;
let store: FakeBackupStore;
let logs: string[];
beforeAll(async () => {
  db = await createTestDb();
  await mkUser(db, { login: 'alice' });
});
beforeEach(() => {
  process.env.CRON_SECRET = SECRET;
  store = new FakeBackupStore();
  h.store = store;
  h.deps = { db };
  logs = [];
  for (const m of ['error', 'warn', 'info', 'log'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logs.push(a.map(String).join(' ')));
  vi.stubGlobal('fetch', netGuard);
});
afterEach(() => {
  delete process.env.CRON_SECRET;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  expect(netGuard).not.toHaveBeenCalled();
});

describe('/api/cron/backup', () => {
  it('maxDuration 60, force-dynamic, GET and POST', () => {
    expect(route.maxDuration).toBe(60);
    expect(route.dynamic).toBe('force-dynamic');
  });

  it('401 without or with a wrong bearer; 503 without CRON_SECRET; the store is never called', async () => {
    for (const m of ['GET', 'POST'] as const) {
      expect((await call(m)).status).toBe(401);
      expect((await call(m, 'Bearer wrong')).status).toBe(401);
    }
    delete process.env.CRON_SECRET;
    expect((await call('POST', `Bearer ${SECRET}`)).status).toBe(503);
    expect(store.log).toEqual([]);
  });

  it('not configured: 503 {error: backup not configured}, the database is never touched', async () => {
    h.store = null;
    h.deps = new Proxy({}, { get: () => { throw new Error('deps touched'); } });
    const r = await call('POST', `Bearer ${SECRET}`);
    expect(r.status).toBe(503);
    expect(await r.json()).toEqual({ error: 'backup not configured' });
  });

  it('authorised: 200 with counts only (no-store, no personal data); a second call the same day: exists', async () => {
    const r = await call('POST', `Bearer ${SECRET}`);
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    const body = await r.json();
    // Mail is not set up here: the OneDrive step's word is added, the answer stays the backup's own.
    expect(body).toMatchObject({ ok: true, status: 'complete', tables: { users: 1 }, onedrive: 'not-connected' });
    expect(JSON.stringify(body)).not.toMatch(PERSONAL);
    const again = await call('GET', `Bearer ${SECRET}`);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ ok: true, status: 'exists', onedrive: 'not-connected' });
    expect(logs).toEqual([]);
  });

  it('busy: 200 {status: busy}; out of time: 202 partial; store failure: 502 with no detail', async () => {
    const day = new Date().toISOString().slice(0, 10);
    store.snapshots.set(day, { day, status: 'writing', schema_version: 1, started_at: '', finished_at: null, counts: null, sha256: null, lease_owner: 'other', lease_until: Date.now() + 60_000 });
    // No complete copy at all: busy is a failure (stale), with no detail.
    const stale = await call('POST', `Bearer ${SECRET}`);
    expect(stale.status).toBe(500);
    expect(await stale.json()).toEqual({ ok: false, error: 'backup stale' });
    // Yesterday's copy is complete: busy is fine.
    completeYesterday(store);
    const busy = await call('POST', `Bearer ${SECRET}`);
    expect(busy.status).toBe(200);
    expect(await busy.json()).toEqual({ ok: true, status: 'busy', day, stale: false });

    store = new FakeBackupStore();
    h.store = store;
    store.failWhen = (s) => s.sql === SQL.putChunk;
    const failed = await call('POST', `Bearer ${SECRET}`);
    expect(failed.status).toBe(502);
    expect(await failed.json()).toEqual({ ok: false, error: 'backup store failed' });
    expect(logs).toEqual(['Backup failed BackupStoreError']);
  });

  it('partial: 202 when the time budget runs out and a recent copy exists; 500 stale (work still done) when none does', async () => {
    await db.insert(users).values(Array.from({ length: 4200 }, (_, i) => ({ id: 700_000 + i, login: `r${i}`, ghCreatedAt: new Date() })));
    const realNow = Date.now;
    const outOfTime = () => {
      // The job's budget clock is Date.now: it jumps far past the budget once the first chunk batch is written.
      let late = false;
      store.beforeBatch = (_n, stmts) => {
        if (stmts[0]?.sql === SQL.putChunk) late = true;
      };
      vi.spyOn(Date, 'now').mockImplementation(() => realNow() + (late ? 10_000_000 : 0));
    };
    outOfTime();
    const stale = await call('POST', `Bearer ${SECRET}`);
    expect(stale.status).toBe(500);
    expect(await stale.json()).toEqual({ ok: false, error: 'backup stale' });
    expect(store.chunks.size).toBe(8); // the partial work was done
    vi.mocked(Date.now).mockRestore();

    store = new FakeBackupStore();
    h.store = store;
    completeYesterday(store);
    outOfTime();
    const r = await call('POST', `Bearer ${SECRET}`);
    expect(r.status).toBe(202);
    expect(await r.json()).toMatchObject({ ok: true, status: 'partial', stale: false });
  });
});

describe('backup store configuration', () => {
  it('null unless both variables are set and the URL is libsql:// or https://', () => {
    expect(backupConfigFromEnv({})).toBeNull();
    expect(backupConfigFromEnv({ TURSO_DATABASE_URL: 'libsql://db.example.turso.io' })).toBeNull();
    expect(backupConfigFromEnv({ TURSO_AUTH_TOKEN: TOKEN })).toBeNull();
    expect(backupConfigFromEnv({ TURSO_DATABASE_URL: '  ', TURSO_AUTH_TOKEN: TOKEN })).toBeNull();
    expect(backupConfigFromEnv({ TURSO_DATABASE_URL: 'http://db.example.turso.io', TURSO_AUTH_TOKEN: TOKEN })).toBeNull();
    expect(backupConfigFromEnv({ TURSO_DATABASE_URL: 'wss://db.example.turso.io', TURSO_AUTH_TOKEN: TOKEN })).toBeNull();
    expect(backupConfigFromEnv({ TURSO_DATABASE_URL: 'not a url', TURSO_AUTH_TOKEN: TOKEN })).toBeNull();
    expect(backupConfigFromEnv({ TURSO_DATABASE_URL: 'libsql://db.example.turso.io', TURSO_AUTH_TOKEN: TOKEN })).toEqual({ url: 'libsql://db.example.turso.io', authToken: TOKEN });
    expect(backupConfigFromEnv({ TURSO_DATABASE_URL: 'https://db.example.turso.io', TURSO_AUTH_TOKEN: TOKEN })).not.toBeNull();
  });

  it('builds a client without any network call, and none when unset', () => {
    expect(backupStoreFromEnv({})).toBeNull();
    const s = backupStoreFromEnv({ TURSO_DATABASE_URL: 'libsql://db.example.turso.io', TURSO_AUTH_TOKEN: TOKEN });
    expect(s).not.toBeNull();
    s!.close();
    expect(logs.join('\n')).not.toContain(TOKEN);
  });
});
