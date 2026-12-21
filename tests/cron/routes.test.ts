import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '@/db/client';
import { cronRuns, pods } from '@/db/schema';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { RecordingMailer } from '@/lib/mail/types';
import { createTestDb } from '../helpers/db';
import { mkPod, mkUser } from './helpers';

const h = vi.hoisted(() => ({ deps: null as unknown, dns: null as unknown }));
vi.mock('@/auth', () => ({ auth: async () => null }));
vi.mock('@/lib/deps', () => ({ getDeps: () => h.deps, dnsProvider: () => h.dns, backupStore: () => null }));

import * as sync from '@/app/api/cron/sync/route';
import * as scan from '@/app/api/cron/scan/route';
import * as inactive from '@/app/api/cron/inactive/route';
import * as backup from '@/app/api/cron/backup/route';
import * as release from '@/app/api/cron/release/route';

const SECRET = 'route-test-cron-secret';
const ROUTES = { sync, scan, inactive, backup, release } as const;
const call = (route: keyof typeof ROUTES, method: 'GET' | 'POST', auth?: string, query = '') =>
  ROUTES[route][method](new Request(`https://www.podu.dev/api/cron/${route}${query}`, { method, headers: auth ? { authorization: auth } : {} }));
const netGuard = vi.fn(async () => {
  throw new Error('network call in a route test');
});
const PERSONAL = /@|example|user\d|pod\d+x|podu\.dev/;

let db: Db;
beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(() => {
  process.env.CRON_SECRET = SECRET;
  const dns = new FakeDnsProvider();
  h.dns = dns;
  h.deps = { db, dns, mailer: new RecordingMailer() };
  vi.spyOn(console, 'error').mockImplementation(() => {});
  // No route test may reach the network.
  vi.stubGlobal('fetch', netGuard);
});
afterEach(() => {
  delete process.env.CRON_SECRET;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  expect(netGuard).not.toHaveBeenCalled();
});

describe('cron routes', () => {
  it('every route: maxDuration 60, force-dynamic, GET and POST', () => {
    for (const r of Object.values(ROUTES)) {
      expect(r.maxDuration).toBe(60);
      expect(r.dynamic).toBe('force-dynamic');
      expect(typeof r.GET).toBe('function');
      expect(typeof r.POST).toBe('function');
    }
  });

  it('401 without or with a wrong bearer; 503 without CRON_SECRET; never runs the job', async () => {
    for (const name of Object.keys(ROUTES) as (keyof typeof ROUTES)[]) {
      for (const method of ['GET', 'POST'] as const) {
        expect((await call(name, method)).status).toBe(401);
        expect((await call(name, method, 'Bearer wrong')).status).toBe(401);
      }
    }
    delete process.env.CRON_SECRET;
    for (const name of Object.keys(ROUTES) as (keyof typeof ROUTES)[]) expect((await call(name, 'GET', `Bearer ${SECRET}`)).status).toBe(503);
  });

  it('authorised: 200 JSON count summaries, no-store, no personal data', async () => {
    const u = await mkUser(db);
    // Deleting: the sync finishes it; nothing is left for the scan, so no network is needed.
    await mkPod(db, u.id, { status: 'deleting' });
    for (const name of ['sync', 'scan', 'inactive', 'release'] as const) {
      for (const method of ['GET', 'POST'] as const) {
        const r = await call(name, method, `Bearer ${SECRET}`);
        expect(r.status).toBe(200);
        expect(r.headers.get('cache-control')).toBe('no-store');
        const body = await r.json();
        expect(body.ok).toBe(true);
        expect(JSON.stringify(body)).not.toMatch(PERSONAL);
      }
    }
    expect(await db.select().from(pods)).toEqual([]);
  });

  it('sync: drift only with ?drift=1 or in the first 5 minutes of the hour (skipped for the fake provider)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2027-01-01T10:30:00Z'));
      expect((await (await call('sync', 'GET', `Bearer ${SECRET}`)).json()).drift).toBe('not-due');
      expect((await (await call('sync', 'GET', `Bearer ${SECRET}`, '?drift=1')).json()).drift).toBe('skipped');
      vi.setSystemTime(new Date('2027-01-01T11:02:00Z'));
      expect((await (await call('sync', 'POST', `Bearer ${SECRET}`)).json()).drift).toBe('skipped');
    } finally {
      vi.useRealTimers();
    }
  });

  it('release: a run-out reserved pod is released only with the bearer; the summary is counts only', async () => {
    const u = await mkUser(db);
    const p = await mkPod(db, u.id, { host: null, records: {}, status: 'reserved', reservedUntil: new Date(Date.now() - 60_000) });
    for (const method of ['GET', 'POST'] as const) {
      expect((await call('release', method)).status).toBe(401);
      expect((await call('release', method, 'Bearer wrong')).status).toBe(401);
    }
    expect((await db.select().from(pods)).map((r) => r.id)).toEqual([p.id]);
    const r = await call('release', 'POST', `Bearer ${SECRET}`);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ ok: true, released: 1, deferred: 0, reminded7: 0, reminded1: 0, skipped: 0 });
    expect(await db.select().from(pods)).toEqual([]);
  });

  it('cron_runs: an authorised sync is recorded with its summary (desk included); a refused call writes nothing', async () => {
    await db.delete(cronRuns);
    expect((await call('sync', 'POST', 'Bearer wrong')).status).toBe(401);
    expect(await db.select().from(cronRuns)).toEqual([]);
    expect((await call('sync', 'POST', `Bearer ${SECRET}`)).status).toBe(200);
    const [row] = await db.select().from(cronRuns);
    expect(row).toMatchObject({ job: 'sync', lastError: null });
    expect(row.lastOkAt).not.toBeNull();
    expect((row.lastSummary as { desk: unknown }).desk).toEqual({ sent: 0, retried: 0, gaveUp: 0, pending: 0, notConfigured: true });
  });
});
