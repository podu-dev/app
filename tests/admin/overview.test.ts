import { describe, expect, it } from 'vitest';
import type { CronRun } from '@/lib/cron/runs';
import { backupHealth, CRON_JOBS, cronHealth, cronHealthAll, dnsSetup, type Health } from '@/lib/admin/health';
import { mailProblem, needsYou, systemProblems, type NeedsInput } from '@/lib/admin/overview';
import { syncFacts } from '@/lib/admin/dns-ops';
import type { MailStatus } from '@/lib/mail/connection';

const NOW = new Date('2027-03-01T12:00:00Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const before = (ms: number) => new Date(NOW.getTime() - ms);
const spec = (job: string) => CRON_JOBS.find((j) => j.job === job)!;
const run = (job: string, over: Partial<CronRun> = {}): CronRun => ({ job, lastStartedAt: null, lastOkAt: null, lastErrorAt: null, lastError: null, lastSummary: null, ...over });

const okRuns = (): CronRun[] => [
  ...CRON_JOBS.map((j) => run(j.job, { lastStartedAt: before(MIN), lastOkAt: before(MIN) })).filter((r) => r.job !== 'backup'),
  run('backup', { lastOkAt: before(HOUR), lastSummary: { ok: true, status: 'complete', day: '2027-03-01' } }),
];
const MAIL_OK = { state: 'connected', failing: false } as MailStatus;
const healthy = (over: Partial<Health> = {}): Health => ({
  db: { ok: true, ms: 3 },
  cron: cronHealthAll(okRuns(), NOW),
  backup: backupHealth(okRuns().find((r) => r.job === 'backup'), NOW),
  mail: MAIL_OK,
  dns: { provider: 'spaceship', dryRun: false },
  desk: { configured: true, pending: 0, oldestPendingAt: null, gaveUp: 0, lastSentAt: null, lastError: null },
  ...over,
});
const none = { open: 0, oldestAt: null };
const input = (over: Partial<NeedsInput> = {}): NeedsInput => ({ reports: none, ns: none, mx: none, names: none, podsNeedingAttention: 0, health: healthy(), ...over });
const keys = (i: NeedsInput) => needsYou(i, NOW).map((n) => n.key);

describe('cronHealth: last run against the expected interval (fake clock)', () => {
  it.each([
    ['sync', 29 * MIN, 'ok'],
    ['sync', 31 * MIN, 'stale'],
    ['scan', 119 * MIN, 'ok'],
    ['scan', 121 * MIN, 'stale'],
    ['release', 35 * HOUR, 'ok'],
    ['release', 37 * HOUR, 'stale'],
    ['inactive', 37 * HOUR, 'stale'],
    ['backup', 37 * HOUR, 'stale'],
  ] as const)('%s, last good run %d ms ago → %s', (job, ago, state) => {
    expect(cronHealth(spec(job), run(job, { lastOkAt: before(ago) }), NOW).state).toBe(state);
  });

  it('failed when the latest result is an error; ok again once a later run succeeds', () => {
    expect(cronHealth(spec('sync'), run('sync', { lastOkAt: before(10 * MIN), lastErrorAt: before(MIN), lastError: 'http_500' }), NOW)).toMatchObject({ state: 'failed', lastError: 'http_500' });
    expect(cronHealth(spec('sync'), run('sync', { lastOkAt: before(MIN), lastErrorAt: before(10 * MIN), lastError: 'http_500' }), NOW).state).toBe('ok');
    expect(cronHealth(spec('sync'), run('sync', { lastErrorAt: before(MIN) }), NOW).state).toBe('failed');
  });

  it('never: no row, or a start that never finished', () => {
    expect(cronHealth(spec('scan'), undefined, NOW).state).toBe('never');
    expect(cronHealth(spec('scan'), run('scan', { lastStartedAt: before(MIN) }), NOW).state).toBe('never');
  });

  it('cronHealthAll lists every known job in order and ignores unknown rows', () => {
    const all = cronHealthAll([run('zzz', { lastOkAt: before(MIN) }), run('sync', { lastOkAt: before(MIN) })], NOW);
    expect(all.map((j) => j.job)).toEqual(['sync', 'scan', 'release', 'inactive', 'backup']);
    expect(all.map((j) => j.state)).toEqual(['ok', 'never', 'never', 'never', 'never']);
  });

  it('the Runs text says when the 5-minute tick runs each job', () => {
    expect(Object.fromEntries(CRON_JOBS.map((j) => [j.job, j.every]))).toEqual({
      sync: 'Every 5 minutes',
      scan: 'Every 30 minutes',
      release: 'Daily, after 04:00 UTC',
      inactive: 'Daily, after 03:00 UTC',
      backup: 'Nightly, 02:00–03:00 UTC',
    });
    expect(cronHealthAll([run('tick', { lastOkAt: before(MIN) })], NOW).map((j) => j.job)).not.toContain('tick');
  });
});

describe('backupHealth', () => {
  const b = (summary: unknown) => backupHealth(run('backup', { lastOkAt: before(HOUR), lastSummary: summary }), NOW);
  it('a complete or existing day names the copy; older than 2 days is stale', () => {
    expect(b({ ok: true, status: 'complete', day: '2027-03-01' })).toEqual({ latestCopy: '2027-03-01', stale: false, last: 'complete' });
    expect(b({ ok: true, status: 'exists', day: '2027-02-27' })).toEqual({ latestCopy: '2027-02-27', stale: false, last: 'complete' });
    expect(b({ ok: true, status: 'complete', day: '2027-02-26' })).toEqual({ latestCopy: '2027-02-26', stale: true, last: 'complete' });
  });
  it('partial or busy: the job’s own stale flag; failure, odd shapes or no run: stale', () => {
    expect(b({ ok: true, status: 'partial', day: '2027-03-01', stale: false })).toEqual({ latestCopy: null, stale: false, last: 'writing' });
    expect(b({ ok: true, status: 'busy', day: '2027-03-01', stale: true })).toMatchObject({ stale: true, last: 'writing' });
    expect(b({ ok: false, error: 'backup stale' })).toEqual({ latestCopy: null, stale: true, last: 'none' });
    expect(b({ ok: true, status: 'complete', day: '<b>' })).toMatchObject({ stale: true, last: 'none' });
    expect(backupHealth(undefined, NOW)).toEqual({ latestCopy: null, stale: true, last: 'none' });
  });
});

describe('needsYou: each source', () => {
  it('nothing needs you when everything is fine', () => {
    expect(needsYou(input(), NOW)).toEqual([]);
    expect(systemProblems(healthy(), NOW)).toEqual([]);
  });

  it('open reports first, with the age of the oldest and a link', () => {
    const [item] = needsYou(input({ reports: { open: 2, oldestAt: before(6 * HOUR).toISOString() } }), NOW);
    expect(item).toEqual({ key: 'reports', tone: 'bad', title: '2 abuse reports are open.', detail: 'The oldest came in 6 h ago.', href: '/admin/reports', linkLabel: 'Review reports' });
    expect(needsYou(input({ reports: { open: 1, oldestAt: null } }), NOW)[0].title).toBe('1 abuse report is open.');
  });

  it('open MX, NS and name requests, each linking to its queue view', () => {
    const at = before(DAY()).toISOString();
    const out = needsYou(input({ ns: { open: 1, oldestAt: at }, mx: { open: 2, oldestAt: at }, names: { open: 1, oldestAt: at } }), NOW);
    expect(out.map((i) => [i.key, i.title, i.href])).toEqual([
      ['mx', '2 email (MX) requests are waiting.', '/admin/queue?type=mx'],
      ['ns', '1 nameserver (NS) request is waiting.', '/admin/queue?type=ns'],
      ['names', '1 reserved name request is waiting.', '/admin/queue?type=name'],
    ]);
  });

  it('pods needing attention (permanent DNS refusal) link to DNS and journal', () => {
    expect(needsYou(input({ podsNeedingAttention: 3 }), NOW)).toEqual([
      expect.objectContaining({ key: 'pods', title: '3 pods need attention.', href: '/admin/dns' }),
    ]);
  });

  it('desk: deliveries given up, and intake not configured (with the rows waiting)', () => {
    const desk = { configured: false, pending: 4, oldestPendingAt: null, gaveUp: 1, lastSentAt: null, lastError: 'not_configured' };
    const out = needsYou(input({ health: healthy({ desk }) }), NOW);
    expect(out.map((i) => i.key)).toEqual(['desk-gave-up', 'desk-config']);
    expect(out[0].title).toBe('1 delivery to Podu Desk was given up.');
    expect(out[1].title).toBe('Desk intake not configured.');
    expect(out[1].detail).toMatch(/^4 deliveries are waiting\./);
    expect(keys(input({ health: healthy({ desk: null }) }))).toEqual(['desk-read']);
  });

  it.each([
    ['needs_reconnect', 'Mail needs a reconnect: no mail is being sent.'],
    ['off_key', 'Mail is off: MAIL_TOKEN_KEY is missing or invalid.'],
    ['not_connected', 'Mail is not connected: no mail is being sent.'],
  ] as const)('mail %s', (state, text) => {
    const out = needsYou(input({ health: healthy({ mail: { state, failing: false } as MailStatus }) }), NOW);
    expect(out).toEqual([{ key: 'mail', tone: 'bad', title: text, href: '/admin/mail', linkLabel: 'Open Email' }]);
  });

  it('mail: connected but failing names the code; connected, off_config and unreadable add nothing', () => {
    expect(mailProblem({ state: 'connected', failing: true, lastErrorCode: 'invalid_client' } as MailStatus)).toBe('Mail is connected, but the last send failed (invalid_client).');
    expect(mailProblem(MAIL_OK)).toBeNull();
    expect(mailProblem({ state: 'off_config' } as MailStatus)).toBeNull();
    expect(mailProblem(null)).toBeNull();
  });

  it('stale backup (no complete copy newer than 2 days)', () => {
    const out = needsYou(input({ health: healthy({ backup: { latestCopy: '2027-02-25', stale: true, last: 'complete' } }) }), NOW);
    expect(out).toEqual([expect.objectContaining({ key: 'backup', tone: 'bad', detail: 'The latest copy is from 2027-02-25.' })]);
  });

  it('cron: a failed job (bad), a stale one and one that never ran (warn), with links where a page exists', () => {
    const runs = okRuns().map((r) =>
      r.job === 'sync' ? { ...r, lastErrorAt: before(30_000), lastError: 'http_500' } : r.job === 'scan' ? { ...r, lastOkAt: before(3 * HOUR) } : r,
    ).filter((r) => r.job !== 'release');
    const out = needsYou(input({ health: healthy({ cron: cronHealthAll(runs, NOW) }) }), NOW);
    expect(out.map((i) => [i.key, i.tone, i.title, i.href])).toEqual([
      ['cron-sync', 'bad', 'DNS sync failed (http_500).', '/admin/dns'],
      ['cron-scan', 'warn', "Health scan hasn't run for a while.", '/admin/system'],
      ['cron-release', 'warn', 'Release unpointed pods has never run.', '/admin/system'],
    ]);
    expect(out[1].detail).toBe('Every 30 minutes. Last good run 3 h ago.');
  });

  it('database down is listed first among system problems', () => {
    expect(keys(input({ health: healthy({ db: { ok: false, ms: null } }) }))).toEqual(['db']);
  });

  it('a DNS_PROVIDER that is not valid is a problem (Overview no longer shows the provider line)', () => {
    const out = needsYou(input({ health: healthy({ dns: { provider: 'invalid', dryRun: false } }) }), NOW);
    expect(out).toEqual([expect.objectContaining({ key: 'dns-provider', tone: 'bad', href: '/admin/system', linkLabel: 'Open System' })]);
    expect(out[0].title).toBe('DNS_PROVIDER is not valid: no DNS changes can be made.');
    expect(keys(input({ health: healthy({ dns: { provider: 'azure', dryRun: true } }) }))).toEqual([]);
  });

  it('every system problem has a button; without a page of its own it is "Open System"', () => {
    const desk = { configured: false, pending: 0, oldestPendingAt: null, gaveUp: 1, lastSentAt: null, lastError: 'not_configured' };
    const out = systemProblems(
      healthy({ db: { ok: false, ms: null }, desk, mail: { state: 'needs_reconnect', failing: false } as MailStatus, backup: { latestCopy: null, stale: true, last: 'none' }, cron: null }),
      NOW,
    );
    expect(out.map((i) => [i.key, i.href, i.linkLabel])).toEqual([
      ['db', '/admin/system', 'Open System'],
      ['desk-gave-up', '/admin/reports?status=all', 'See reports'],
      ['desk-config', '/admin/system', 'Open System'],
      ['mail', '/admin/mail', 'Open Email'],
      ['backup', '/admin/system', 'Open System'],
      ['cron-read', '/admin/system', 'Open System'],
    ]);
    expect(systemProblems(healthy({ desk: null }), NOW)).toEqual([expect.objectContaining({ key: 'desk-read', href: '/admin/system', linkLabel: 'Open System' })]);
  });

  it('order: reports, requests, pods, then the system', () => {
    const at = before(HOUR).toISOString();
    const k = keys(input({ reports: { open: 1, oldestAt: at }, ns: { open: 1, oldestAt: at }, podsNeedingAttention: 1, health: healthy({ db: { ok: false, ms: null } }) }));
    expect(k).toEqual(['reports', 'ns', 'pods', 'db']);
  });
});

function DAY() {
  return 24 * HOUR;
}

describe('dnsSetup', () => {
  it('provider and dry-run flag; a bad DNS_PROVIDER reads as invalid without echoing it', () => {
    const prev = process.env.DNS_PROVIDER;
    try {
      process.env.DNS_PROVIDER = 'azure';
      expect(dnsSetup({ DNS_DRY_RUN: '1' })).toEqual({ provider: 'azure', dryRun: true });
      process.env.DNS_PROVIDER = 'secret-value-xyz';
      expect(dnsSetup({})).toEqual({ provider: 'invalid', dryRun: false });
    } finally {
      if (prev === undefined) delete process.env.DNS_PROVIDER;
      else process.env.DNS_PROVIDER = prev;
    }
  });
});

describe('summaries in a fixed shape', () => {
  it('syncFacts', () => {
    const s = syncFacts({
      ok: true, budget: 90, requests: 12,
      pending: { tried: 3, active: 2, failed: 1, skipped: 0, permanent: 1 },
      reserved: { tried: 0, done: 0, failed: 0 }, deleting: { tried: 1, done: 1, failed: 0 },
      drift: { capped: false, deleted: 1, dropped: 0, reapplied: 2, reapplyFailed: 0, foreign: 0 },
      shared: { removed: 0, synced: 1, failed: 0, busy: 0, skipped: 0 },
    });
    expect(s).toMatchObject({ requests: 12, budget: 90, pending: { tried: 3, active: 2, failed: 1, permanent: 1 }, drift: '1 deleted, 2 re-applied, 0 failed' });
    expect(syncFacts({ ok: true, drift: { capped: true, deletes: 40, drops: 0, foreign: 0 } })?.drift).toBe('Held back: over the deletion cap (40 deletes)');
    expect(syncFacts({ ok: true, drift: 'not-due' })?.drift).toBe('not-due');
    expect(syncFacts({ ok: false })).toBeNull();
    expect(syncFacts('x')).toBeNull();
  });
});
