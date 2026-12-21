import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { createTestDb } from '../helpers/db';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { rateLimits } from '@/db/schema';
import type { Db } from '@/db/client';

const h = vi.hoisted(() => ({ deps: null as unknown, now: new Date('2026-11-18T10:00:00.000Z') }));
vi.mock('@/auth', () => ({ auth: async () => null }));
vi.mock('@/lib/deps', () => ({ getDeps: () => h.deps }));

import { POST as CHECK } from '@/app/api/check/route';

const WWW = 'https://www.podu.dev';
const TOO_MANY = { error: 'Too many checks. Wait a minute and try again.' };
let db: Db;

const check = (ip: string | null, name = 'freename') =>
  CHECK(
    new Request('https://dash.podu.dev/api/check', {
      method: 'POST',
      headers: { origin: WWW, 'content-type': 'application/json', ...(ip ? { 'x-forwarded-for': ip } : {}) },
      body: JSON.stringify({ name }),
    }),
  );
/** `n` checks spread over the 10-second windows from `start` (10 per window), so the burst limit never trips. */
async function spread(ip: string, start: number, n: number) {
  for (let i = 0; i < n; i++) {
    h.now = new Date(start + Math.floor(i / 10) * 10_000);
    expect((await check(ip)).status).toBe(200);
  }
}

beforeAll(async () => {
  db = await createTestDb();
  h.deps = { db, dns: new FakeDnsProvider(), now: () => h.now };
});
// Turnstile off: these tests are about the per-IP limits alone (tests/api/www-apis.test.ts covers Turnstile).
beforeEach(() => {
  vi.stubEnv('TURNSTILE_SECRET', '');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('POST /api/check throttle', () => {
  it('the 61st check in a minute from one IP is 429 with Retry-After and no-store; another IP is unaffected', async () => {
    await spread('203.0.113.10', Date.parse('2026-11-18T10:00:00.000Z'), 60);
    h.now = new Date('2026-11-18T10:00:55.000Z');
    const r = await check('203.0.113.10');
    expect(r.status).toBe(429);
    expect(await r.json()).toEqual(TOO_MANY);
    expect(r.headers.get('Retry-After')).toBe('5');
    expect(r.headers.get('Cache-Control')).toBe('no-store');
    const other = await check('203.0.113.11');
    expect(other.status).toBe(200);
    expect(await other.json()).toMatchObject({ status: 'free' });
  });

  it('the 21st check in 10 seconds is 429 even when the minute stays under 60', async () => {
    h.now = new Date('2026-11-18T10:30:02.000Z');
    for (let i = 0; i < 20; i++) expect((await check('203.0.113.12')).status).toBe(200);
    const r = await check('203.0.113.12');
    expect(r.status).toBe(429);
    expect(r.headers.get('Retry-After')).toBe('8');
  });

  it('the 601st check in an hour is 429 even when each minute stays under 60', async () => {
    const ip = '203.0.113.20';
    for (let m = 0; m < 10; m++) await spread(ip, Date.UTC(2026, 10, 18, 11, m, 0), 60);
    h.now = new Date('2026-11-18T11:30:00.000Z');
    const r = await check(ip);
    expect(r.status).toBe(429);
    expect(r.headers.get('Retry-After')).toBe('1800');
    expect(await r.json()).toEqual(TOO_MANY);
  }, 60_000);

  it('never stores the raw IP', async () => {
    const rows = await db.select().from(rateLimits);
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(r.key).not.toContain('203.0.113');
      expect(r.key).toMatch(/^([0-9a-f]{32}|unknown)$/);
      expect(r.bucket).toMatch(/^check:(10|60|3600)$/);
    }
  });

  it("requests without an IP share the 'unknown' key, which is limited too", async () => {
    h.now = new Date('2026-11-18T12:00:00.000Z');
    for (let i = 0; i < 20; i++) expect((await check(null)).status).toBe(200);
    expect((await check(null)).status).toBe(429);
    const unknown = (await db.select().from(rateLimits)).filter((r) => r.key === 'unknown');
    expect(unknown.map((r) => r.bucket).sort()).toEqual(['check:10', 'check:3600', 'check:60']);
  });
});
