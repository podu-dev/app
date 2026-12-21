import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import type { Db } from '@/db/client';
import { cronRuns } from '@/db/schema';
import { createTestDb } from '../helpers/db';

const h = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('@/auth', () => ({ auth: async () => null }));
// cronRoute writes its bookkeeping through getDeps().db: a PGlite database here, never a real one.
vi.mock('@/lib/deps', () => ({ getDeps: () => ({ db: h.db }) }));
import { cronAuthorized, cronRoute } from '@/lib/cron/auth';

let db: Db;
beforeAll(async () => {
  db = await createTestDb();
  h.db = db;
});

const URL_ = 'https://www.podu.dev/api/cron/sync';
const req = (auth?: string) => new Request(URL_, { headers: auth === undefined ? {} : { authorization: auth } });

describe('cronAuthorized', () => {
  beforeEach(() => {
    process.env.CRON_SECRET = 'cron-secret-value-1234567890';
  });
  afterEach(() => {
    delete process.env.CRON_SECRET;
  });

  it('accepts the exact bearer token', () => {
    expect(cronAuthorized(req('Bearer cron-secret-value-1234567890'))).toEqual({ ok: true });
  });

  it('401 without a header, with a wrong token, a token of another length, another scheme or a bare token', async () => {
    for (const h of [undefined, 'Bearer nope', 'Bearer cron-secret-value-123456789', 'Bearer cron-secret-value-12345678901', 'Basic cron-secret-value-1234567890', 'cron-secret-value-1234567890', 'Bearer ', '']) {
      const r = cronAuthorized(req(h));
      expect(r.ok).toBe(false);
      if (r.ok) continue;
      expect(r.response.status).toBe(401);
      expect(r.response.headers.get('cache-control')).toBe('no-store');
      const body = await r.response.json();
      expect(body).toEqual({ error: 'Unauthorized.' });
    }
  });

  it('503 when CRON_SECRET is unset or blank, whatever the request sends', async () => {
    for (const secret of [undefined, '', '   ']) {
      if (secret === undefined) delete process.env.CRON_SECRET;
      else process.env.CRON_SECRET = secret;
      for (const h of [undefined, 'Bearer ', 'Bearer x']) {
        const r = cronAuthorized(req(h));
        expect(r.ok).toBe(false);
        if (!r.ok) expect(r.response.status).toBe(503);
      }
    }
  });
});

describe('cronRoute', () => {
  beforeEach(() => {
    process.env.CRON_SECRET = 's3cret-cron';
  });
  afterEach(() => {
    delete process.env.CRON_SECRET;
  });

  it('runs the job only when authorised and answers JSON with no-store', async () => {
    let ran = 0;
    const job = async () => {
      ran++;
      return { ok: true, n: 3 };
    };
    const denied = await cronRoute(req('Bearer wrong'), job);
    expect(denied.status).toBe(401);
    expect(ran).toBe(0);
    const r = await cronRoute(req('Bearer s3cret-cron'), job);
    expect(r.status).toBe(200);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(await r.json()).toEqual({ ok: true, n: 3 });
    expect(ran).toBe(1);
  });

  it('a throwing job is a plain 500 (guarded), never the error message', async () => {
    const r = await cronRoute(req('Bearer s3cret-cron'), async () => {
      throw new Error('secret detail alice@example.com');
    });
    expect(r.status).toBe(500);
    expect(JSON.stringify(await r.json())).not.toContain('alice');
  });

  it('a job may choose its status (e.g. 503 when not configured)', async () => {
    const r = await cronRoute(req('Bearer s3cret-cron'), async () => ({ status: 503, body: { ok: false, skipped: 'not-configured' } }));
    expect(r.status).toBe(503);
    expect(r.headers.get('cache-control')).toBe('no-store');
  });
});

describe('cronRoute: cron_runs bookkeeping', () => {
  const at = (job: string) => new Request(`https://dash.podu.dev/api/cron/${job}`, { headers: { authorization: 'Bearer s3cret-cron' } });
  const runOf = async (job: string) => (await db.select().from(cronRuns)).find((r) => r.job === job);
  beforeEach(async () => {
    process.env.CRON_SECRET = 's3cret-cron';
    await db.delete(cronRuns);
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => {
    delete process.env.CRON_SECRET;
    vi.restoreAllMocks();
  });

  it('records start, ok and the count summary for the job named by the path', async () => {
    const before = Date.now();
    expect((await cronRoute(at('sync'), async () => ({ ok: true, sent: 2 }))).status).toBe(200);
    const row = await runOf('sync');
    expect(row?.lastStartedAt?.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(row?.lastOkAt?.getTime()).toBeGreaterThanOrEqual(row!.lastStartedAt!.getTime());
    expect(row).toMatchObject({ lastErrorAt: null, lastError: null, lastSummary: { ok: true, sent: 2 } });
  });

  it('a throwing job: last_error is the error class only (never the message); the ok time of an earlier run stays', async () => {
    await cronRoute(at('scan'), async () => ({ ok: true }));
    const okAt = (await runOf('scan'))?.lastOkAt;
    const r = await cronRoute(at('scan'), async () => {
      throw new TypeError('secret detail alice@example.com');
    });
    expect(r.status).toBe(500);
    const row = await runOf('scan');
    expect(row).toMatchObject({ lastError: 'TypeError', lastOkAt: okAt });
    expect(row?.lastErrorAt).not.toBeNull();
    expect(JSON.stringify(row)).not.toContain('alice');
  });

  it('a job answering 4xx/5xx is recorded as an error with its status code and body', async () => {
    await cronRoute(at('backup'), async () => ({ status: 503, body: { ok: false, skipped: 'not-configured' } }));
    expect(await runOf('backup')).toMatchObject({ lastError: 'http_503', lastOkAt: null, lastSummary: { ok: false, skipped: 'not-configured' } });
  });

  it('nothing is written on 401 or 503 (auth fails before any database work)', async () => {
    await cronRoute(new Request('https://dash.podu.dev/api/cron/sync', { headers: { authorization: 'Bearer wrong' } }), async () => ({ ok: true }));
    delete process.env.CRON_SECRET;
    await cronRoute(at('sync'), async () => ({ ok: true }));
    expect(await db.select().from(cronRuns)).toEqual([]);
  });

  it('a failing bookkeeping write never fails the job', async () => {
    await db.execute(sql`alter table cron_runs rename to cron_runs_away`);
    try {
      let ran = 0;
      const r = await cronRoute(at('inactive'), async () => {
        ran++;
        return { ok: true };
      });
      expect(r.status).toBe(200);
      expect(ran).toBe(1);
    } finally {
      await db.execute(sql`alter table cron_runs_away rename to cron_runs`);
    }
  });

  it('an unexpected path is recorded under a safe name', async () => {
    await cronRoute(new Request('https://dash.podu.dev/api/cron/Weird%20Name!', { headers: { authorization: 'Bearer s3cret-cron' } }), async () => ({ ok: true }));
    expect((await db.select().from(cronRuns)).map((r) => r.job)).toEqual(['unknown']);
  });
});
