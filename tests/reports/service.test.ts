import { describe, it, expect, beforeAll } from 'vitest';
import { and, eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { abuseReports, rateLimits } from '@/db/schema';
import { createAbuseReport } from '@/lib/reports/service';
import type { Db } from '@/db/client';
import type { Deps } from '@/lib/pods/service';

let db: Db;
let deps: Deps;
beforeAll(async () => {
  db = await createTestDb();
  deps = { db, dns: new FakeDnsProvider() };
});
const ok = { podName: 'rep-one', reason: 'phishing' as const, details: 'Looks like a fake login page.' };
// A fresh caller key per call, so the per-pod tests are not limited by the per-IP limit.
let caller = 0;
const run = (o: Record<string, unknown>, key = `caller-${++caller}`, d: Deps = deps) =>
  createAbuseReport(d, { ...ok, ...o } as Parameters<typeof createAbuseReport>[1], key);

describe('createAbuseReport', () => {
  it('stores a report, normalising the name, for a pod that does not exist', async () => {
    expect(await run({ podName: '  Rep-One ', reporterEmail: 'a@example.com' })).toEqual({ ok: true });
    const rows = await db.select().from(abuseReports);
    expect(rows[0]).toMatchObject({ podName: 'rep-one', reason: 'phishing', status: 'open', reporterEmail: 'a@example.com' });
  });
  it('rejects a bad pod name', async () => {
    expect(await run({ podName: 'Not A Name!' })).toEqual({ ok: false, status: 400, error: 'Enter the pod name as it appears, like myapp.' });
  });
  it('rejects an unknown reason', async () => {
    expect(await run({ reason: 'boredom' })).toEqual({ ok: false, status: 400, error: 'Choose a reason from the list.' });
  });
  it('rejects short details', async () => {
    expect(await run({ details: 'too short' })).toEqual({ ok: false, status: 400, error: 'Tell us what you saw in 10 to 2000 characters.' });
  });
  it('rejects long details', async () => {
    expect(await run({ details: 'x'.repeat(2001) })).toEqual({ ok: false, status: 400, error: 'Tell us what you saw in 10 to 2000 characters.' });
  });
  it('rejects a bad email', async () => {
    expect(await run({ reporterEmail: 'nope' })).toEqual({ ok: false, status: 400, error: 'That email address does not look right.' });
    expect(await run({ reporterEmail: 'a'.repeat(250) + '@b.co' })).toMatchObject({ ok: false, status: 400 });
  });
  it('treats an empty email as none', async () => {
    expect(await run({ podName: 'rep-two', reporterEmail: '' })).toEqual({ ok: true });
  });
  it('429 on the 6th report for one pod in an hour, other pods unaffected', async () => {
    for (let i = 0; i < 5; i++) expect(await run({ podName: 'rep-rate' })).toEqual({ ok: true });
    expect(await run({ podName: 'rep-rate' })).toEqual({ ok: false, status: 429, error: "Too many reports for this pod. We've got them.", retryAfter: expect.any(Number) });
    expect(await run({ podName: 'rep-rate2' })).toEqual({ ok: true });
  });
  it('the per-pod 429 says when the oldest counted report leaves the hour (retryAfter, whole seconds)', async () => {
    const at = (iso: string): Deps => ({ ...deps, now: () => new Date(iso) });
    for (let i = 0; i < 5; i++) expect(await run({ podName: 'rep-wait' }, undefined, at(`2031-01-01T10:0${i}:00.000Z`))).toEqual({ ok: true });
    // The 5th newest was sent at 10:00:00, so a slot frees at 11:00:00.
    expect(await run({ podName: 'rep-wait' }, undefined, at('2031-01-01T10:20:00.500Z'))).toMatchObject({ status: 429, retryAfter: 2400 });
  });
  it('old reports fall out of the window', async () => {
    const past: Deps = { ...deps, now: () => new Date(Date.now() + 2 * 3_600_000) };
    expect(await createAbuseReport(past, { ...ok, podName: 'rep-rate' }, 'caller-past')).toEqual({ ok: true });
  });
});

describe('createAbuseReport: per-IP and global limits', () => {
  const PER_IP = { ok: false, status: 429, error: "You've sent several reports in the last hour. Try again later or email abuse@podu.dev.", retryAfter: 3300 };
  const GLOBAL = { ok: false, status: 429, error: "We're getting a lot of reports right now. Please email abuse@podu.dev.", retryAfter: 3600 };
  const at = (iso: string): Deps => ({ ...deps, now: () => new Date(iso) });
  /** Hits stored for bucket+key in the hour window starting at `hour`. */
  const countFor = async (bucket: string, key: string, hour: string) =>
    (await db.select().from(rateLimits).where(and(eq(rateLimits.bucket, bucket), eq(rateLimits.key, key), eq(rateLimits.windowStart, new Date(hour))))).reduce(
      (n, r) => n + r.hits,
      0,
    );

  it('429 on the 6th report from one IP in an hour (different pods); another IP is unaffected; not stored', async () => {
    const d = at('2030-01-01T10:05:00.000Z');
    for (let i = 0; i < 5; i++) expect(await run({ podName: `ipcap-${i}` }, 'ipkey-a', d)).toEqual({ ok: true });
    expect(await run({ podName: 'ipcap-5' }, 'ipkey-a', d)).toEqual(PER_IP);
    expect(await db.select().from(abuseReports).where(eq(abuseReports.podName, 'ipcap-5'))).toHaveLength(0);
    expect(await run({ podName: 'ipcap-5' }, 'ipkey-b', d)).toEqual({ ok: true });
    expect(await run({ podName: 'ipcap-6' }, 'ipkey-a', at('2030-01-01T11:00:00.000Z'))).toEqual({ ok: true });
  });

  it('invalid reports and per-pod-limited reports do not count against the IP or the global limit', async () => {
    const d = at('2030-01-02T10:00:00.000Z');
    expect(await run({ podName: 'Not A Name!' }, 'ipkey-c', d)).toMatchObject({ status: 400 });
    expect(await run({ reason: 'boredom' }, 'ipkey-c', d)).toMatchObject({ status: 400 });
    expect(await run({ details: 'short' }, 'ipkey-c', d)).toMatchObject({ status: 400 });
    expect(await run({ reporterEmail: 'nope' }, 'ipkey-c', d)).toMatchObject({ status: 400 });
    expect(await countFor('report-ip:3600', 'ipkey-c', '2030-01-02T10:00:00.000Z')).toBe(0);
    expect(await countFor('report-all:3600', 'global', '2030-01-02T10:00:00.000Z')).toBe(0);
    for (let i = 0; i < 5; i++) expect(await run({ podName: 'busy-pod' }, `ipkey-d${i}`, d)).toEqual({ ok: true });
    expect(await run({ podName: 'busy-pod' }, 'ipkey-c', d)).toMatchObject({ status: 429, error: "Too many reports for this pod. We've got them." });
    expect(await countFor('report-ip:3600', 'ipkey-c', '2030-01-02T10:00:00.000Z')).toBe(0);
    for (let i = 0; i < 5; i++) expect(await run({ podName: `valid-${i}` }, 'ipkey-c', d)).toEqual({ ok: true });
    expect(await countFor('report-all:3600', 'global', '2030-01-02T10:00:00.000Z')).toBe(10);
  });

  it('429 on the 201st report in an hour overall, from fresh IPs and pods; a per-IP refusal does not use up the global count', async () => {
    const d = at('2030-01-03T10:00:00.000Z');
    for (let i = 0; i < 200; i++) expect(await run({ podName: `glob-${i}` }, `g-${Math.floor(i / 5)}`, d)).toEqual({ ok: true });
    expect(await countFor('report-all:3600', 'global', '2030-01-03T10:00:00.000Z')).toBe(200);
    // g-0 already sent 5: refused per IP before the global count is touched.
    expect(await run({ podName: 'glob-x' }, 'g-0', d)).toEqual({ ...PER_IP, retryAfter: 3600 });
    expect(await countFor('report-all:3600', 'global', '2030-01-03T10:00:00.000Z')).toBe(200);
    expect(await run({ podName: 'glob-last' }, 'g-fresh', d)).toEqual(GLOBAL);
    const stored = (await db.select().from(abuseReports)).filter((r) => r.podName.startsWith('glob-'));
    expect(stored).toHaveLength(200);
    expect(await run({ podName: 'glob-next-hour' }, 'g-fresh2', at('2030-01-03T11:00:00.000Z'))).toEqual({ ok: true });
  }, 60_000);

  it('stores no IP or IP key on the report row', async () => {
    const [row] = await db.select().from(abuseReports).limit(1);
    expect(Object.keys(row).sort()).not.toContain('ip');
    expect(JSON.stringify(row)).not.toContain('ipkey-');
  });
});
