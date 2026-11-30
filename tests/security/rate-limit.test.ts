import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { createHmac } from 'node:crypto';
import { createTestDb } from '../helpers/db';
import { rateLimits } from '@/db/schema';
import { hit, ipKey, userKey, userScopeKey } from '@/lib/security/rate-limit';
import type { Db } from '@/db/client';

let db: Db;
beforeAll(async () => {
  db = await createTestDb();
});

const env = { ...process.env };
afterEach(() => {
  process.env = { ...env };
});

describe('userKey', () => {
  it('is the first 32 hex chars of HMAC-SHA256(salt, user purpose label + id), never the id', () => {
    process.env.RATE_LIMIT_SALT = 'salt-one';
    const k = userKey(4242);
    expect(k).toBe(createHmac('sha256', 'salt-one').update('podu:ratelimit:user:v1\n4242').digest('hex').slice(0, 32));
    expect(k).not.toContain('4242');
    expect(userKey(4243)).not.toBe(k);
  });
  it('never equals the IP key of the same text (separate purpose labels)', () => {
    process.env.RATE_LIMIT_SALT = 'salt-one';
    expect(userKey(4242)).not.toBe(ipKey('4242'));
  });
});

describe('userScopeKey', () => {
  it('hashes the user id and the scope together under its own purpose label: neither is stored in plain text', () => {
    process.env.RATE_LIMIT_SALT = 'salt-one';
    const k = userScopeKey(4242, 'pod:alice-blog');
    expect(k).toBe(createHmac('sha256', 'salt-one').update('podu:ratelimit:user-scope:v1\n4242:pod:alice-blog').digest('hex').slice(0, 32));
    expect(k).toMatch(/^[0-9a-f]{32}$/);
    expect(k).not.toContain('alice');
    expect(k).not.toContain('4242');
  });
  it('a separate key per scope and per user, never the plain user key', () => {
    process.env.RATE_LIMIT_SALT = 'salt-one';
    const k = userScopeKey(4242, 'pod:alice');
    expect(userScopeKey(4242, 'pod:bob')).not.toBe(k);
    expect(userScopeKey(4243, 'pod:alice')).not.toBe(k);
    expect(userKey(4242)).not.toBe(k);
  });
});

describe('ipKey', () => {
  it('an IPv4-mapped IPv6 address keys like the IPv4 address', () => {
    process.env.RATE_LIMIT_SALT = 'salt-one';
    expect(ipKey('::ffff:203.0.113.7')).toBe(ipKey('203.0.113.7'));
    expect(ipKey('::FFFF:203.0.113.7')).toBe(ipKey('203.0.113.7'));
    expect(ipKey(' 203.0.113.7 ')).toBe(ipKey('203.0.113.7'));
  });
  it('IPv6 addresses key by their /64, whatever the spelling', () => {
    process.env.RATE_LIMIT_SALT = 'salt-one';
    const k = ipKey('2001:db8:1:2::1');
    expect(k).toBe(createHmac('sha256', 'salt-one').update('podu:ratelimit:v1\n2001:db8:1:2::/64').digest('hex').slice(0, 32));
    expect(ipKey('2001:0DB8:0001:0002:ffff:ffff:ffff:ffff')).toBe(k);
    expect(ipKey('2001:db8:1:2:aaaa::9')).toBe(k);
    expect(ipKey('2001:db8:1:3::1')).not.toBe(k);
  });
  it('something that is not an IP is still hashed, never stored raw', () => {
    process.env.RATE_LIMIT_SALT = 'salt-one';
    expect(ipKey('not-an-ip')).toMatch(/^[0-9a-f]{32}$/);
    expect(ipKey('not-an-ip')).not.toBe(ipKey('203.0.113.7'));
  });
  it("is 'unknown' for a missing or empty IP", () => {
    expect(ipKey(null)).toBe('unknown');
    expect(ipKey('')).toBe('unknown');
  });
  it('is the first 32 hex chars of HMAC-SHA256(RATE_LIMIT_SALT, purpose label + ip), never the IP', () => {
    process.env.RATE_LIMIT_SALT = 'salt-one';
    const k = ipKey('203.0.113.7');
    expect(k).toBe(createHmac('sha256', 'salt-one').update('podu:ratelimit:v1\n203.0.113.7').digest('hex').slice(0, 32));
    expect(k).toMatch(/^[0-9a-f]{32}$/);
    expect(k).not.toContain('203.0.113.7');
  });
  it('falls back to AUTH_SECRET and reads the secret per call', () => {
    delete process.env.RATE_LIMIT_SALT;
    process.env.AUTH_SECRET = 'auth-a';
    const a = ipKey('203.0.113.7');
    expect(a).toBe(createHmac('sha256', 'auth-a').update('podu:ratelimit:v1\n203.0.113.7').digest('hex').slice(0, 32));
    process.env.AUTH_SECRET = 'auth-b';
    expect(ipKey('203.0.113.7')).not.toBe(a);
  });
  it('throws in production when neither secret is set, naming both variables', () => {
    delete process.env.RATE_LIMIT_SALT;
    delete process.env.AUTH_SECRET;
    (process.env as Record<string, string>).NODE_ENV = 'production';
    expect(() => ipKey('203.0.113.7')).toThrow(/RATE_LIMIT_SALT.*AUTH_SECRET/);
  });
  it('uses a fixed dev secret outside production when neither is set', () => {
    delete process.env.RATE_LIMIT_SALT;
    delete process.env.AUTH_SECRET;
    (process.env as Record<string, string>).NODE_ENV = 'test';
    expect(ipKey('203.0.113.7')).toMatch(/^[0-9a-f]{32}$/);
    expect(ipKey('203.0.113.7')).toBe(ipKey('203.0.113.7'));
  });
});

describe('hit', () => {
  const W = [{ seconds: 60, max: 3 }];
  it('allows up to max in a window, then refuses with the seconds left in the window', async () => {
    const t = new Date('2026-11-18T10:00:15.000Z');
    for (let i = 0; i < 3; i++) expect(await hit(db, 't1', 'k', W, t)).toEqual({ ok: true });
    expect(await hit(db, 't1', 'k', W, t)).toEqual({ ok: false, retryAfter: 45 });
  });
  it('stores one row per bucket+window with the window length in the bucket name', async () => {
    const t = new Date('2026-11-18T10:00:15.000Z');
    await hit(db, 't2', 'k', [{ seconds: 60, max: 9 }, { seconds: 3600, max: 99 }], t);
    await hit(db, 't2', 'k', [{ seconds: 60, max: 9 }, { seconds: 3600, max: 99 }], t);
    const rows = (await db.select().from(rateLimits)).filter((r) => r.bucket.startsWith('t2:'));
    expect(rows.map((r) => [r.bucket, r.windowStart.toISOString(), r.hits]).sort()).toEqual([
      ['t2:3600', '2026-11-18T10:00:00.000Z', 2],
      ['t2:60', '2026-11-18T10:00:00.000Z', 2],
    ]);
  });
  it('starts afresh in the next window', async () => {
    const t = new Date('2026-11-18T11:00:59.000Z');
    for (let i = 0; i < 4; i++) await hit(db, 't3', 'k', W, t);
    expect(await hit(db, 't3', 'k', W, t)).toEqual({ ok: false, retryAfter: 1 });
    expect(await hit(db, 't3', 'k', W, new Date('2026-11-18T11:01:00.000Z'))).toEqual({ ok: true });
  });
  it('retryAfter is at least 1 and rounds up', async () => {
    const t = new Date('2026-11-18T12:00:59.999Z');
    for (let i = 0; i < 3; i++) await hit(db, 't4', 'k', W, t);
    expect(await hit(db, 't4', 'k', W, t)).toEqual({ ok: false, retryAfter: 1 });
    const u = new Date('2026-11-18T12:01:00.400Z');
    for (let i = 0; i < 3; i++) await hit(db, 't4', 'k', W, u);
    expect(await hit(db, 't4', 'k', W, u)).toEqual({ ok: false, retryAfter: 60 });
  });
  it('keys are independent', async () => {
    const t = new Date('2026-11-18T13:00:00.000Z');
    for (let i = 0; i < 4; i++) await hit(db, 't5', 'a', W, t);
    expect(await hit(db, 't5', 'b', W, t)).toEqual({ ok: true });
  });
  it('the longer window refuses when the short one is fine, with its own retryAfter', async () => {
    const ws = [{ seconds: 60, max: 100 }, { seconds: 3600, max: 2 }];
    expect(await hit(db, 't6', 'k', ws, new Date('2026-11-18T14:00:00.000Z'))).toEqual({ ok: true });
    expect(await hit(db, 't6', 'k', ws, new Date('2026-11-18T14:10:00.000Z'))).toEqual({ ok: true });
    expect(await hit(db, 't6', 'k', ws, new Date('2026-11-18T14:20:00.000Z'))).toEqual({ ok: false, retryAfter: 2400 });
  });
});
