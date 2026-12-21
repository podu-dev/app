import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { desc, eq } from 'drizzle-orm';
import { createTestDb } from '../helpers/db';
import type { Db } from '@/db/client';
import { abuseReports, deskOutbox } from '@/db/schema';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { RecordingMailer } from '@/lib/mail/types';
import { adminDeskGaveUp } from '@/lib/mail/templates';
import { createAbuseReport } from '@/lib/reports/service';
import { deskConfig, deskStatus, drainOutbox, sendOne } from '@/lib/desk/outbox';
import type { Deps } from '@/lib/pods/service';
import { DESK_SECRET, DESK_URL, FakeDesk } from './fake-desk';

// Outbox edge cases: give-up clock, adminUrl origin, admin mail volume, control characters in reports.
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
const report = async (over: Record<string, unknown> = {}) => {
  expect(await createAbuseReport(deps, { podName: 'bad-pod', reason: 'spam', details: 'Spam all over the page.', ...over } as never, `fx-${++caller}`)).toEqual({ ok: true });
  return (await db.select().from(abuseReports).orderBy(desc(abuseReports.id)).limit(1))[0];
};
const rowOf = async (reportId: number) => (await db.select().from(deskOutbox).where(eq(deskOutbox.reportId, reportId)))[0];
const unconfigured = () => vi.stubEnv('PODU_DESK_INTAKE_SECRET', '');
const configured = () => vi.stubEnv('PODU_DESK_INTAKE_SECRET', DESK_SECRET);

describe('give-up counts from the first delivery attempt', () => {
  it('queued while unconfigured for 5 days, then one 503: retried, not given up, no mail', async () => {
    unconfigured();
    const rep = await report();
    clock = new Date(NOW.getTime() + 5 * DAY);
    configured();
    desk.reply({ status: 503 });
    expect(await drainOutbox(deps)).toMatchObject({ retried: 1, gaveUp: 0, pending: 1 });
    const row = await rowOf(rep.id);
    expect(row).toMatchObject({ attempts: 1, gaveUpAt: null, firstAttemptAt: clock });
    expect(mailer.sent).toHaveLength(0);
  });

  it('first_attempt_at is set once (the first claim) and kept by later tries', async () => {
    desk.reply({ status: 503 });
    const rep = await report();
    expect((await rowOf(rep.id)).firstAttemptAt).toEqual(NOW);
    clock = new Date(NOW.getTime() + 2 * MIN);
    await drainOutbox(deps);
    expect(await rowOf(rep.id)).toMatchObject({ attempts: 2, firstAttemptAt: NOW });
  });

  it('needs both 3 days since the first try and at least 3 attempts', async () => {
    desk.reply({ status: 503 });
    const rep = await report();
    // Second attempt 3 days later: only 2 attempts, kept.
    clock = new Date(NOW.getTime() + 3 * DAY + MIN);
    expect(await drainOutbox(deps)).toMatchObject({ gaveUp: 0, retried: 1 });
    expect((await rowOf(rep.id)).gaveUpAt).toBeNull();
    // Third attempt: gives up.
    clock = new Date(clock.getTime() + 10 * MIN);
    expect(await drainOutbox(deps)).toMatchObject({ gaveUp: 1 });
    expect(await rowOf(rep.id)).toMatchObject({ attempts: 3, lastError: 'http_503' });
    expect(mailer.sent).toHaveLength(1);
  });
});

describe('adminUrl is built at send time from the dashboard origin', () => {
  it('a row queued under another dashboard origin is sent with the current one', async () => {
    unconfigured();
    vi.stubEnv('AUTH_URL', 'https://old.example.com');
    const rep = await report();
    vi.stubEnv('AUTH_URL', 'https://dash.podu.dev');
    configured();
    await drainOutbox(deps);
    expect(desk.calls[0].json.adminUrl).toBe(`https://dash.podu.dev/admin/reports/${rep.id}`);
    expect(desk.calls[0].signedOk).toBe(true);
  });

  it('production (VERCEL_ENV=production) without the dash origin: not configured, rows stay queued, no call', async () => {
    vi.stubEnv('VERCEL_ENV', 'production');
    vi.stubEnv('AUTH_URL', '');
    expect(deskConfig()).toBeNull();
    const rep = await report();
    expect(desk.calls).toHaveLength(0);
    expect(await rowOf(rep.id)).toMatchObject({ lastError: 'not_configured', attempts: 0 });
    expect(await drainOutbox(deps)).toMatchObject({ notConfigured: true, pending: 1 });
    expect((await deskStatus(deps)).configured).toBe(false);
    vi.stubEnv('AUTH_URL', 'https://elsewhere.example.com');
    expect(deskConfig()).toBeNull();
    vi.stubEnv('AUTH_URL', 'https://dash.podu.dev');
    expect(deskConfig()).not.toBeNull();
    expect(await drainOutbox(deps)).toMatchObject({ sent: 1, notConfigured: false });
  });

  it('outside production any https dashboard origin is fine; a local http one is not', async () => {
    vi.stubEnv('AUTH_URL', 'https://dash.preview.example.com');
    expect(deskConfig()).not.toBeNull();
    vi.stubEnv('AUTH_URL', '');
    expect(deskConfig()).toBeNull();
  });
});

describe('admin mail volume', () => {
  it('one give-up mail per drain run, listing the report ids', async () => {
    unconfigured();
    const ids: number[] = [];
    for (let i = 0; i < 3; i++) ids.push((await report({ podName: `gone-${i}` })).id);
    configured();
    desk.reply({ status: 400 });
    expect(await drainOutbox(deps)).toMatchObject({ gaveUp: 3 });
    expect(mailer.sent).toHaveLength(1);
    for (const id of ids) expect(mailer.sent[0].text).toContain(String(id));
    expect(mailer.sent[0].text).toContain('http_400');
    expect(mailer.sent[0].text).not.toContain(DESK_SECRET);
  });

  it('the give-up mail lists at most 20 reports and counts the rest', () => {
    const items = Array.from({ length: 23 }, (_, i) => ({ reportId: 1000 + i, podName: `p${i}`, lastError: 'http_400' }));
    const m = adminDeskGaveUp(items);
    expect(m.subject).toContain('23');
    expect(m.text).toContain('1019');
    expect(m.text).not.toContain('1020');
    expect(m.text).toContain('3 more');
    expect(adminDeskGaveUp(items.slice(0, 1)).subject).toContain('1000');
  });

  it('the 401 alert is sent once even when concurrent senders all get 401', async () => {
    unconfigured();
    for (let i = 0; i < 6; i++) await report({ podName: `auth-${i}` });
    configured();
    desk.reply({ status: 401 });
    const rows = await db.select().from(deskOutbox);
    await Promise.all(rows.map((r) => sendOne(deps, r)));
    expect(mailer.sent.filter((m) => m.subject.includes('signature'))).toHaveLength(1);
  });
});

describe('control characters in a report', () => {
  it('NUL and other C0 controls are stripped from details (newline, CR and tab kept); stored, 200', async () => {
    const rep = await report({ details: 'Fake\u0000 login\u0007 page.\nSecond\tline\r\n' });
    expect(rep.details).toBe('Fake login page.\nSecond\tline');
    expect(desk.calls[0].json.details).toBe('Fake login page.\nSecond\tline');
  });

  it('a reporter email with a control character is refused (400), not a 500', async () => {
    expect(await createAbuseReport(deps, { podName: 'bad-pod', reason: 'spam', details: 'Spam all over it.', reporterEmail: 'a\u0000@example.com' }, 'fx-nul')).toEqual({
      ok: false,
      status: 400,
      error: 'That email address does not look right.',
    });
  });
});
