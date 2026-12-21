import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { desc, eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import type { Db } from '@/db/client';
import { abuseReports, deskOutbox } from '@/db/schema';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { RecordingMailer } from '@/lib/mail/types';
import { createAbuseReport } from '@/lib/reports/service';
import { deskConfig, deskStatus, drainOutbox, queueStatus, sendOne } from '@/lib/desk/outbox';
import { prune } from '@/lib/cron/prune';
import { loadHealth } from '@/lib/admin/health';
import { systemProblems } from '@/lib/admin/overview';
import type { Deps } from '@/lib/pods/service';
import { DESK_SECRET, DESK_URL, FakeDesk } from './fake-desk';

const NOW = new Date('2027-03-01T12:00:00.000Z');
const MIN = 60_000;
const DAY = 86_400_000;
let db: Db;
let clock: Date;
let desk: FakeDesk;
let mailer: RecordingMailer;
let deps: Deps;

beforeAll(async () => {
  db = await createTestDb();
});
beforeEach(async () => {
  await db.delete(deskOutbox);
  await db.delete(abuseReports);
  clock = NOW;
  desk = new FakeDesk({ status: 201 });
  mailer = new RecordingMailer();
  deps = { db, dns: new FakeDnsProvider(), mailer, now: () => clock, desk: { fetchImpl: desk.fetch, timeoutMs: 50 } };
  vi.stubEnv('PODU_DESK_INTAKE_URL', DESK_URL);
  vi.stubEnv('PODU_DESK_INTAKE_SECRET', DESK_SECRET);
  vi.stubEnv('AUTH_URL', 'https://dash.podu.dev');
  vi.stubEnv('MAIL_ADMIN_TO', 'admin@example.com');
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

let caller = 0;
const report = async (over: Record<string, unknown> = {}, d: Deps = deps) => {
  const r = await createAbuseReport(d, { podName: 'bad-pod', reason: 'phishing', details: 'A fake bank login page.', reporterEmail: 'r@example.com', ...over } as never, `k-${++caller}`);
  expect(r).toEqual({ ok: true });
  const [rep] = await db.select().from(abuseReports).orderBy(desc(abuseReports.id)).limit(1);
  return rep;
};
const rows = () => db.select().from(deskOutbox).orderBy(deskOutbox.id);
const rowOf = async (reportId: number, kind: 'report' | 'status' = 'report') =>
  (await db.select().from(deskOutbox).where(eq(deskOutbox.reportId, reportId))).find((r) => r.kind === kind)!;
const at = (ms: number) => new Date(NOW.getTime() + ms);
const drain = (o: Parameters<typeof drainOutbox>[1] = {}) => drainOutbox(deps, o);

describe('deskConfig', () => {
  it('needs an https URL and a secret of at least 32 characters; strips a trailing slash', () => {
    expect(deskConfig()).toEqual({ url: DESK_URL, secret: DESK_SECRET });
    vi.stubEnv('PODU_DESK_INTAKE_URL', `${DESK_URL}/`);
    expect(deskConfig()?.url).toBe(DESK_URL);
    vi.stubEnv('PODU_DESK_INTAKE_URL', 'http://desk.test.invalid/api/intake/podu-report');
    expect(deskConfig()).toBeNull();
    vi.stubEnv('PODU_DESK_INTAKE_URL', 'not a url');
    expect(deskConfig()).toBeNull();
    vi.stubEnv('PODU_DESK_INTAKE_URL', DESK_URL);
    vi.stubEnv('PODU_DESK_INTAKE_SECRET', 'x'.repeat(31));
    expect(deskConfig()).toBeNull();
    vi.stubEnv('PODU_DESK_INTAKE_SECRET', '');
    expect(deskConfig()).toBeNull();
    vi.stubEnv('PODU_DESK_INTAKE_SECRET', DESK_SECRET);
    vi.stubEnv('PODU_DESK_INTAKE_URL', '');
    expect(deskConfig()).toBeNull();
  });
});

describe('new report → desk', () => {
  it('stores the report and its outbox row, sends at once, signed, with exactly the contract fields', async () => {
    const rep = await report();
    expect(desk.calls).toHaveLength(1);
    const c = desk.calls[0];
    expect(c.url).toBe(DESK_URL);
    expect(c.signedOk).toBe(true);
    expect(c.ts).toBe(String(Math.floor(NOW.getTime() / 1000)));
    expect(c.redirect).toBe('manual');
    expect(c.json).toEqual({
      reportId: String(rep.id),
      podName: 'bad-pod',
      reason: 'phishing',
      details: 'A fake bank login page.',
      reporterEmail: 'r@example.com',
      createdAt: NOW.toISOString(),
      adminUrl: `https://dash.podu.dev/admin/reports/${rep.id}`,
    });
    const row = await rowOf(rep.id);
    // The stored body plus the adminUrl built at send time; the raw body is its one JSON.stringify.
    expect(row.body).not.toHaveProperty('adminUrl');
    expect(c.body).toBe(JSON.stringify({ ...row.body, adminUrl: `https://dash.podu.dev/admin/reports/${rep.id}` }));
    expect(row).toMatchObject({ kind: 'report', attempts: 1, sentAt: NOW, gaveUpAt: null, lastError: null });
  });

  it('omits reporterEmail when the reporter gave none', async () => {
    await report({ reporterEmail: '' });
    expect(desk.calls[0].json).not.toHaveProperty('reporterEmail');
  });

  it('200 (duplicate) counts as sent', async () => {
    desk.reply({ status: 200 });
    const rep = await report();
    expect((await rowOf(rep.id)).sentAt).toEqual(NOW);
  });

  it('never blocks the reporter: desk 503, throwing fetch, timeout and a hang that ignores abort all still answer ok', async () => {
    for (const reply of [{ status: 503 }, { throws: new TypeError('fetch failed') }, { hang: true as const }, { hang: true as const, ignoreAbort: true }]) {
      desk.reply(reply);
      const started = Date.now();
      const rep = await report();
      expect(Date.now() - started).toBeLessThan(3000);
      expect((await rowOf(rep.id)).sentAt).toBeNull();
    }
    expect(await db.select().from(abuseReports)).toHaveLength(4);
  });

  it('a fetch that rejects with a plain Error is a network failure, never the reporter\'s', async () => {
    const broken: Deps = { ...deps, desk: { fetchImpl: () => Promise.reject(new Error('boom')), timeoutMs: 50 } };
    await report({}, broken);
    expect(await rows()).toHaveLength(1);
  });
});

describe('failures and backoff', () => {
  it('503 / timeout / network: attempts+1, next attempt by the 1, 5, 15, 60, 60 minute schedule', async () => {
    desk.reply({ status: 503 });
    const rep = await report();
    let row = await rowOf(rep.id);
    expect(row).toMatchObject({ attempts: 1, lastError: 'http_503', sentAt: null, gaveUpAt: null });
    expect(row.nextAttemptAt).toEqual(at(1 * MIN));

    const steps: [Parameters<FakeDesk['reply']>[0], string, number][] = [
      [{ hang: true }, 'timeout', 5],
      [{ throws: new TypeError('fetch failed') }, 'network', 15],
      [{ status: 502 }, 'http_502', 60],
      [{ status: 500 }, 'http_500', 60],
    ];
    for (const [reply, code, minutes] of steps) {
      // Not due yet: nothing is sent.
      clock = new Date(row.nextAttemptAt.getTime() - 1000);
      expect(await drain()).toMatchObject({ sent: 0, retried: 0, pending: 1 });
      clock = row.nextAttemptAt;
      desk.reply(reply);
      expect(await drain()).toMatchObject({ sent: 0, retried: 1, gaveUp: 0, pending: 1, notConfigured: false });
      row = await rowOf(rep.id);
      expect(row.lastError).toBe(code);
      expect(row.nextAttemptAt).toEqual(new Date(clock.getTime() + minutes * MIN));
    }
    expect(row.attempts).toBe(5);
    clock = row.nextAttemptAt;
    desk.reply({ status: 201 });
    expect(await drain()).toMatchObject({ sent: 1, pending: 0 });
    expect((await rowOf(rep.id)).sentAt).toEqual(clock);
  });

  it('429 honours Retry-After (seconds) and stops the run', async () => {
    desk.reply({ status: 503 });
    const a = await report({ podName: 'pod-a' });
    const b = await report({ podName: 'pod-b' });
    clock = at(2 * MIN);
    desk.reply({ status: 429, headers: { 'retry-after': '120' } });
    expect(await drain()).toMatchObject({ sent: 0, retried: 1, pending: 2 });
    expect((await rowOf(a.id)).nextAttemptAt).toEqual(at(2 * MIN + 120_000));
    expect((await rowOf(a.id)).lastError).toBe('http_429');
    expect((await rowOf(b.id)).attempts).toBe(1);
  });

  it('400 and 413: gave up at once with one admin mail', async () => {
    desk.reply({ status: 400 });
    const rep = await report();
    const row = await rowOf(rep.id);
    expect(row).toMatchObject({ gaveUpAt: NOW, lastError: 'http_400', sentAt: null });
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0].to).toBe('admin@example.com');
    expect(mailer.sent[0].subject).toContain(String(rep.id));
    expect(mailer.sent[0].text).toContain('bad-pod');
    expect(mailer.sent[0].text).toContain('http_400');
    expect(mailer.sent[0].text).not.toContain(DESK_SECRET);
    // Later runs neither resend it nor mail again.
    clock = at(DAY);
    expect(await drain()).toMatchObject({ sent: 0, retried: 0, gaveUp: 0, pending: 0 });
    expect(desk.calls).toHaveLength(1);
    expect(mailer.sent).toHaveLength(1);

    desk.reply({ status: 413 });
    const big = await report({ podName: 'pod-big' });
    expect((await rowOf(big.id)).lastError).toBe('http_413');
    expect((await rowOf(big.id)).gaveUpAt).not.toBeNull();
    expect(mailer.sent).toHaveLength(2);
  });

  it('401: keeps retrying; at most one admin alert per day across rows', async () => {
    desk.reply({ status: 401 });
    const a = await report({ podName: 'pod-a' });
    await report({ podName: 'pod-b' });
    expect((await rowOf(a.id))).toMatchObject({ lastError: 'http_401', gaveUpAt: null, sentAt: null });
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0].text).not.toContain(DESK_SECRET);
    clock = at(1 * MIN);
    await drain();
    clock = at(6 * MIN);
    await drain();
    expect(mailer.sent).toHaveLength(1);
    clock = at(DAY + MIN);
    await drain();
    expect(mailer.sent).toHaveLength(2);
    // A fixed secret: delivered.
    desk.reply({ status: 201 });
    clock = at(DAY + 2 * 60 * MIN);
    expect(await drain()).toMatchObject({ sent: 2, pending: 0 });
  });

  it('a row still failing 3 days after it was queued gives up with one admin mail', async () => {
    desk.reply({ status: 503 });
    const rep = await report();
    clock = at(3 * DAY - MIN);
    await drain();
    expect((await rowOf(rep.id)).gaveUpAt).toBeNull();
    clock = at(3 * DAY + 10 * MIN);
    expect(await drain()).toMatchObject({ gaveUp: 1, pending: 0 });
    const row = await rowOf(rep.id);
    expect(row.gaveUpAt).toEqual(clock);
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0].text).toContain('http_503');
    clock = at(4 * DAY);
    await drain();
    expect(mailer.sent).toHaveLength(1);
  });

  it('unconfigured: the report is stored and queued, no fetch, drain says notConfigured', async () => {
    vi.stubEnv('PODU_DESK_INTAKE_SECRET', '');
    const rep = await report();
    expect(desk.calls).toHaveLength(0);
    expect(await rowOf(rep.id)).toMatchObject({ attempts: 0, sentAt: null, gaveUpAt: null, lastError: 'not_configured' });
    clock = at(5 * DAY);
    expect(await drain()).toEqual({ sent: 0, retried: 0, gaveUp: 0, pending: 1, notConfigured: true });
    expect(desk.calls).toHaveLength(0);
    expect((await rowOf(rep.id)).gaveUpAt).toBeNull();
    // Configured later: delivered (one try first, never an immediate give-up).
    vi.stubEnv('PODU_DESK_INTAKE_SECRET', DESK_SECRET);
    expect(await drain()).toMatchObject({ sent: 1, pending: 0, notConfigured: false });
  });
});

describe('status calls', () => {
  it('queues a status row for the report; sent to <url>/<id>/status after the report row; held while it is pending', async () => {
    desk.reply({ status: 503 });
    const rep = await report();
    await db.transaction((tx) => queueStatus(tx, rep.id, 'taken_down', 'Phishing confirmed.', NOW));
    const status = await rowOf(rep.id, 'status');
    expect(status.body).toEqual({ decision: 'taken_down', note: 'Phishing confirmed.' });
    // Held: the report row is not sent yet.
    expect(await sendOne(deps, status)).toBe('held');
    clock = at(1 * MIN);
    desk.reply({ status: 503 });
    await drain();
    expect(desk.calls.map((c) => c.url)).toEqual([DESK_URL, DESK_URL]);
    clock = at(6 * MIN);
    desk.reply({ status: 201 }, { status: 200 });
    expect(await drain()).toMatchObject({ sent: 2, pending: 0 });
    const last = desk.calls.at(-1)!;
    expect(last.url).toBe(`${DESK_URL}/${rep.id}/status`);
    expect(last.signedOk).toBe(true);
    expect(last.json).toEqual({ reportId: String(rep.id), decision: 'taken_down', note: 'Phishing confirmed.' });
  });

  it('the status body carries reportId equal to the path id, also for a row queued before the field existed', async () => {
    const rep = await report();
    const other = await report({ podName: 'pod-two' });
    // A row as an older build stored it: no reportId in the body.
    await db.insert(deskOutbox).values({ reportId: other.id, kind: 'status', body: { decision: 'dismissed' }, nextAttemptAt: NOW, createdAt: NOW });
    await db.transaction((tx) => queueStatus(tx, rep.id, 'dismissed', undefined, NOW));
    expect(await drain()).toMatchObject({ pending: 0 });
    const statusCalls = desk.calls.filter((c) => c.url.endsWith('/status'));
    expect(statusCalls).toHaveLength(2);
    for (const c of statusCalls) {
      expect(c.signedOk).toBe(true);
      const id = c.url.slice(DESK_URL.length + 1, -'/status'.length);
      expect(c.json).toEqual({ reportId: id, decision: 'dismissed' });
    }
    expect(statusCalls.map((c) => (c.json as { reportId: string }).reportId).sort()).toEqual([String(rep.id), String(other.id)].sort());
  });

  it('a report with no outbox row (made before the outbox) gets its report row queued with the status', async () => {
    const [rep] = await db.insert(abuseReports).values({ podName: 'old-pod', reason: 'spam', details: 'Spam pages everywhere.', createdAt: NOW }).returning();
    await db.transaction((tx) => queueStatus(tx, rep.id, 'dismissed', undefined, NOW));
    expect((await rows()).map((r) => r.kind)).toEqual(['report', 'status']);
    expect((await rowOf(rep.id, 'status')).body).toEqual({ decision: 'dismissed' });
    expect(await drain()).toMatchObject({ sent: 2 });
    expect(desk.calls.map((c) => c.url)).toEqual([DESK_URL, `${DESK_URL}/${rep.id}/status`]);
  });

  it('404 on a status call: gave up with an admin mail; a status behind a given-up report gives up without a call', async () => {
    const rep = await report();
    await db.transaction((tx) => queueStatus(tx, rep.id, 'dismissed', 'Not abuse.', NOW));
    desk.reply({ status: 404 });
    expect(await drain()).toMatchObject({ gaveUp: 1 });
    expect((await rowOf(rep.id, 'status')).lastError).toBe('http_404');
    expect(mailer.sent).toHaveLength(1);

    desk.reply({ status: 400 });
    const other = await report({ podName: 'pod-two' });
    expect((await rowOf(other.id)).gaveUpAt).not.toBeNull();
    await db.transaction((tx) => queueStatus(tx, other.id, 'dismissed', undefined, NOW));
    const calls = desk.calls.length;
    expect(await drain()).toMatchObject({ gaveUp: 1, pending: 0 });
    expect(desk.calls).toHaveLength(calls);
    expect((await rowOf(other.id, 'status')).lastError).toBe('report_gave_up');
  });

  it('a later decision replaces the status body and sends again', async () => {
    const rep = await report();
    await db.transaction((tx) => queueStatus(tx, rep.id, 'dismissed', 'First.', NOW));
    await drain();
    clock = at(MIN);
    await db.transaction((tx) => queueStatus(tx, rep.id, 'taken_down', 'Second.', clock));
    expect((await rowOf(rep.id, 'status'))).toMatchObject({ sentAt: null, attempts: 0, body: { decision: 'taken_down', note: 'Second.' } });
    expect(await drain()).toMatchObject({ sent: 1 });
  });
});

describe('drain', () => {
  it('two concurrent drains send each row at most once', async () => {
    vi.stubEnv('PODU_DESK_INTAKE_SECRET', '');
    for (let i = 0; i < 6; i++) await report({ podName: `pod-c${i}` });
    vi.stubEnv('PODU_DESK_INTAKE_SECRET', DESK_SECRET);
    const [a, b] = await Promise.all([drain(), drain()]);
    expect(a.sent + b.sent).toBe(6);
    const ids = desk.calls.map((c) => c.json.reportId);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(6);
  });

  it('respects maxRows and the time budget', async () => {
    vi.stubEnv('PODU_DESK_INTAKE_SECRET', '');
    for (let i = 0; i < 4; i++) await report({ podName: `pod-m${i}` });
    vi.stubEnv('PODU_DESK_INTAKE_SECRET', DESK_SECRET);
    expect(await drain({ maxRows: 3 })).toMatchObject({ sent: 3, pending: 1 });
    expect(await drain({ elapsedMs: () => 1e9 })).toMatchObject({ sent: 0, pending: 1 });
    expect(await drain()).toMatchObject({ sent: 1, pending: 0 });
  });

  it('stops after three retry outcomes in a row (desk down)', async () => {
    vi.stubEnv('PODU_DESK_INTAKE_SECRET', '');
    for (let i = 0; i < 5; i++) await report({ podName: `pod-d${i}` });
    vi.stubEnv('PODU_DESK_INTAKE_SECRET', DESK_SECRET);
    desk.reply({ status: 503 });
    expect(await drain()).toMatchObject({ retried: 3, pending: 5 });
  });
});

describe('deskStatus', () => {
  it('reports configuration, backlog, give-ups, last send and last error', async () => {
    expect(await deskStatus(deps)).toEqual({ configured: true, pending: 0, oldestPendingAt: null, gaveUp: 0, lastSentAt: null, lastError: null });
    await report({ podName: 'pod-ok' });
    clock = at(MIN);
    desk.reply({ status: 503 });
    await report({ podName: 'pod-wait' });
    clock = at(2 * MIN);
    desk.reply({ status: 400 });
    await report({ podName: 'pod-bad' });
    expect(await deskStatus(deps)).toEqual({ configured: true, pending: 1, oldestPendingAt: at(MIN).toISOString(), gaveUp: 1, lastSentAt: NOW.toISOString(), lastError: 'http_503' });
    vi.stubEnv('PODU_DESK_INTAKE_URL', '');
    expect((await deskStatus(deps)).configured).toBe(false);
  });

  // Only give-ups that still need attention count: after the last successful delivery AND within the
  // last 7 days (both, so always the fewer), and never a status row that gave up only because its report gave up.
  describe('gaveUp counts only give-ups that still need attention', () => {
    let rid = 9000;
    const row = (over: Partial<typeof deskOutbox.$inferInsert>) =>
      db.insert(deskOutbox).values({ reportId: ++rid, kind: 'report', body: {}, createdAt: at(-30 * DAY), ...over });
    const gaveUp = async () => (await deskStatus(deps)).gaveUp;

    it('counts a give-up with no delivery ever, inside 7 days; not one older than 7 days', async () => {
      await row({ gaveUpAt: at(-6 * DAY), lastError: 'http_400' });
      await row({ gaveUpAt: at(-8 * DAY), lastError: 'http_400' });
      expect(await gaveUp()).toBe(1);
    });

    it('a successful delivery after a give-up clears it; a give-up after the last delivery still counts', async () => {
      await row({ gaveUpAt: at(-3 * DAY), lastError: 'http_400' });
      await row({ sentAt: at(-2 * DAY) });
      expect(await gaveUp()).toBe(0);
      await row({ gaveUpAt: at(-DAY), lastError: 'timeout' });
      expect(await gaveUp()).toBe(1);
      // Older than 7 days, even with no later delivery: not counted.
      clock = at(7 * DAY);
      expect(await gaveUp()).toBe(0);
    });

    it("does not count a status row that gave up only because its report gave up ('report_gave_up')", async () => {
      await row({ gaveUpAt: at(-DAY), lastError: 'http_400' });
      await row({ reportId: rid, kind: 'status', gaveUpAt: at(-DAY), lastError: 'report_gave_up' });
      expect(await gaveUp()).toBe(1);
    });

    it('the Admin Overview item uses that count, text unchanged', async () => {
      await row({ gaveUpAt: at(-DAY), lastError: 'http_400' });
      await row({ gaveUpAt: at(-DAY), lastError: 'http_400' });
      await row({ gaveUpAt: at(-30 * DAY + MIN), lastError: 'http_400' });
      const items = systemProblems(await loadHealth(deps, clock), clock);
      expect(items.find((i) => i.key === 'desk-gave-up')?.title).toBe('2 deliveries to Podu Desk were given up.');
    });
  });
});

describe('retention', () => {
  it('prunes sent rows 30 days after sent_at and gave-up rows 30 days after gave_up_at; keeps a sent report row while its status waits', async () => {
    const sent = await report({ podName: 'pod-sent' });
    desk.reply({ status: 400 });
    const gave = await report({ podName: 'pod-gave' });
    desk.reply({ status: 201 });
    const held = await report({ podName: 'pod-held' });
    vi.stubEnv('PODU_DESK_INTAKE_SECRET', '');
    await db.transaction((tx) => queueStatus(tx, held.id, 'dismissed', undefined, NOW));
    const waiting = await report({ podName: 'pod-wait' });

    clock = at(30 * DAY - MIN);
    expect((await prune(deps)).deskOutbox).toBe(0);
    clock = at(30 * DAY + MIN);
    expect((await prune(deps)).deskOutbox).toBe(2);
    const left = (await rows()).map((r) => `${r.reportId}:${r.kind}`);
    expect(left.sort()).toEqual([`${held.id}:report`, `${held.id}:status`, `${waiting.id}:report`].sort());
    expect(left).not.toContain(`${sent.id}:report`);
    expect(left).not.toContain(`${gave.id}:report`);
  });
});
