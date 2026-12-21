import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setFakeAdmins } from '../helpers/session';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { BRAND_REFUSAL } from '@/lib/requests/constants';
import type { Overview } from '@/lib/admin/overview';
import type { ReportDetail, ReportPage as ReportList } from '@/lib/admin/reports';
import type { QueueItem } from '@/lib/admin/queue';
import type { CronRun } from '@/lib/cron/runs';

const h = vi.hoisted(() => ({
  session: null as null | { user: { id: number; login: string } },
  getDeps: vi.fn(() => ({ db: {} })),
  refresh: vi.fn(),
  desk: null as null | { url: string; secret: string },
}));
vi.mock('@/lib/admin/guard', async (orig) => ({ ...(await orig<typeof import('@/lib/admin/guard')>()), isAdminUser: (await import('../helpers/session')).fakeIsAdminUser }));
vi.mock('@/auth', () => ({ auth: async () => (await import('../helpers/session')).withSignIn(h.session) }));
vi.mock('@/lib/deps', () => ({ getDeps: h.getDeps }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  },
  useRouter: () => ({ refresh: h.refresh }),
  usePathname: () => '/admin/reports/7',
}));
vi.mock('@/lib/desk/outbox', () => ({ deskConfig: () => h.desk }));
vi.mock('@/lib/security/ai-usage', () => ({ aiCheckStatus: vi.fn(async () => ({ state: 'on', spentUsd: 1.25, capUsd: 10, calls: 42 })) }));
vi.mock('@/lib/admin/health', async (orig) => ({ ...(await orig<typeof import('@/lib/admin/health')>()), loadHealth: vi.fn(async () => health()) }));

const NOW_ISO = new Date(Date.now() - 2 * 3_600_000).toISOString();
const run = (job: string, over: Partial<CronRun> = {}): CronRun => ({ job, lastStartedAt: null, lastOkAt: new Date(), lastErrorAt: null, lastError: null, lastSummary: null, ...over });

const REPORT = {
  id: 7, podName: 'alice', podStatus: 'active', owner: 'octo', reason: 'phishing', details: '<script>alert(1)</script> fake bank login',
  reporterEmail: 'reporter@example.com', status: 'open' as const, decidedBy: null, decisionNote: null, createdAt: NOW_ISO, resolvedAt: null,
};
const health = (): Overview['health'] => ({
  db: { ok: true, ms: 4 },
  cron: [
    { job: 'sync', label: 'DNS sync', every: 'Every 5 minutes', staleAfterMs: 1, href: '/admin/dns', state: 'failed', lastStartedAt: null, lastOkAt: NOW_ISO, lastErrorAt: NOW_ISO, lastError: 'http_500', summary: null },
    { job: 'backup', label: 'Nightly backup', every: 'Daily', staleAfterMs: 1, state: 'ok', lastStartedAt: null, lastOkAt: NOW_ISO, lastErrorAt: null, lastError: null, summary: null },
  ],
  backup: { latestCopy: '2027-02-28', stale: false, last: 'complete' },
  mail: { state: 'needs_reconnect', failing: false } as Overview['health']['mail'],
  oneDrive: { tone: 'warn', text: 'OneDrive backup: off (mail is not connected).' },
  dns: { provider: 'spaceship', dryRun: true },
  desk: { configured: false, pending: 2, oldestPendingAt: null, gaveUp: 0, lastSentAt: null, lastError: 'not_configured' },
});
const overview = (): Overview => ({
  pending: { reports: { open: 1, oldestAt: NOW_ISO }, ns: { open: 1, oldestAt: NOW_ISO }, mx: { open: 0, oldestAt: null }, names: { open: 0, oldestAt: null } },
  pods: { total: 3, states: [{ key: 'live', label: 'Live', count: 2 }, { key: 'needs-attention', label: 'Needs attention', count: 1 }] },
  users: { total: 9, activeWeek: 2 },
  health: health(),
  recent: [{ id: 1, at: NOW_ISO, actor: '@boss', action: 'report_dismiss', podName: 'bob' }],
  waiting: [{ kind: 'ns', id: 3, name: 'carol', provider: null, createdAt: NOW_ISO }],
  needs: [
    { key: 'reports', tone: 'bad', title: '1 abuse report is open.', href: '/admin/reports', linkLabel: 'Review reports' },
    { key: 'mail', tone: 'bad', title: 'Mail needs a reconnect: no mail is being sent.', href: '/admin/mail', linkLabel: 'Open Email' },
    { key: 'desk-config', tone: 'warn', title: 'Desk intake not configured.', href: '/admin/system', linkLabel: 'Open System' },
  ],
});
vi.mock('@/lib/admin/overview', async (orig) => ({ ...(await orig<typeof import('@/lib/admin/overview')>()), loadOverview: vi.fn(async () => overview()) }));

const page = (over: Partial<ReportList> = {}): ReportList => ({ rows: [REPORT], total: 30, page: 1, pageSize: 25, counts: { open: 30, actioned: 1, dismissed: 2 }, ...over });
const detail = (over: Partial<ReportDetail> = {}): ReportDetail => ({
  report: REPORT,
  pod: { name: 'alice', status: 'active', state: { key: 'live', label: 'Live', tone: 'ok' }, owner: 'octo', ownerBanned: false, host: 'vercel' },
  others: { open: 0, total: 1 },
  desk: [
    { kind: 'report', decision: null, delivery: 'queued', attempts: 1, queuedAt: NOW_ISO, sentAt: null, gaveUpAt: null, nextAttemptAt: NOW_ISO, lastError: 'not_configured' },
  ],
  ...over,
});
vi.mock('@/lib/admin/reports', async (orig) => ({
  ...(await orig<typeof import('@/lib/admin/reports')>()),
  listReportsPage: vi.fn(async () => page()),
  getReportDetail: vi.fn(async () => detail()),
}));

const OPEN = { status: 'open' as const, decidedBy: null, decisionNote: null, decidedAt: null };
const QUEUE: QueueItem[] = [
  { ...OPEN, key: 'mx-4', id: 4, kind: 'mx', pod: 'carol', requester: 'octo', createdAt: '2027-03-01T10:00:00.000Z', reason: 'Team mail',
    mx: { ...OPEN, id: 4, podName: 'carol', podStatus: 'active', podTarget: ['203.0.113.7'], podOnA: true, owner: 'octo', ownerId: 9, accountAgeDays: 400, mailServers: [{ priority: 10, host: 'mx.zoho.eu' }], provider: 'Zoho <Mail>', reason: 'Team mail', createdAt: '2027-03-01T10:00:00.000Z' } },
  { ...OPEN, key: 'ns-3', id: 3, kind: 'ns', pod: 'alice', requester: 'octo', createdAt: '2027-03-01T11:00:00.000Z', reason: 'Own DNS',
    ns: { ...OPEN, id: 3, podName: 'alice', podStatus: 'active', owner: 'octo', ownerId: 9, accountAgeDays: 400, nameservers: [{ host: 'ns1.example.com', resolves: true }, { host: 'ns2.example.com', resolves: false }], reason: 'Own DNS', createdAt: '2027-03-01T11:00:00.000Z' } },
  { ...OPEN, key: 'name-5', id: 5, kind: 'name', pod: 'ali', requester: 'ali-dev', createdAt: '2027-03-01T12:00:00.000Z', reason: 'It is my name',
    name: { ...OPEN, id: 5, name: 'ali', requester: 'ali-dev', requesterId: 10, accountAgeDays: 400, banned: false, podsUsed: 1, podLimit: 5, host: null, records: null, reason: 'It is my name', createdAt: '2027-03-01T12:00:00.000Z' } },
  { status: 'rejected', decidedBy: '@boss', decisionNote: 'No', decidedAt: '2027-02-02T12:00:00.000Z', key: 'name-1', id: 1, kind: 'name', pod: 'zz', requester: 'q', createdAt: '2027-02-01T12:00:00.000Z', reason: 'r',
    name: { status: 'rejected', decidedBy: '@boss', decisionNote: 'No', decidedAt: '2027-02-02T12:00:00.000Z', id: 1, name: 'zz', requester: 'q', requesterId: 11, accountAgeDays: 10, banned: true, podsUsed: 5, podLimit: 5, host: null, records: null, reason: 'r', createdAt: '2027-02-01T12:00:00.000Z' } },
];
vi.mock('@/lib/admin/queue', async (orig) => ({
  ...(await orig<typeof import('@/lib/admin/queue')>()),
  loadQueue: vi.fn(async () => QUEUE),
  reservedReasons: vi.fn(async (_d: unknown, names: string[]) => new Map(names.map((n) => [n, 'Two-letter name']))),
}));
vi.mock('@/lib/admin/dns-ops', async (orig) => ({
  ...(await orig<typeof import('@/lib/admin/dns-ops')>()),
  dnsProblems: vi.fn(async () => [
    { id: 1, name: 'alice', owner: 'octo', state: { key: 'needs-attention', label: 'Needs attention', tone: 'warn' }, kind: 'permanent', error: 'invalid record', updatedAt: NOW_ISO, canResync: true },
    { id: 2, name: 'gone', owner: 'octo', state: { key: 'suspended', label: 'Taken down', tone: 'danger' }, kind: 'retrying', error: 'timeout', updatedAt: NOW_ISO, canResync: false },
  ]),
  sharedSets: vi.fn(async () => [{ label: '_vercel', values: 2, version: 3, appliedVersion: 2, state: 'waiting', leaseUntil: null, alertedAt: null }]),
  listJournal: vi.fn(async () => ({ rows: [{ id: 1, type: 'CNAME', name: 'alice', value: 'cname.vercel-dns.com', podId: 1, podName: 'alice', writtenAt: NOW_ISO }, { id: 2, type: 'A', name: 'old', value: '203.0.113.7', podId: 99, podName: null, writtenAt: NOW_ISO }], total: 120 })),
}));
const RUNS = { list: [] as CronRun[] };
vi.mock('@/lib/cron/runs', () => ({ listCronRuns: vi.fn(async () => RUNS.list) }));

import OverviewPage, { generateMetadata as overviewMeta } from '@/app/(dash)/admin/page';
import ReportsPage, { generateMetadata as reportsMeta } from '@/app/(dash)/admin/reports/page';
import ReportPage, { generateMetadata as reportMeta } from '@/app/(dash)/admin/reports/[id]/page';
import QueuePage, { generateMetadata as queueMeta } from '@/app/(dash)/admin/queue/page';
import DnsPage, { generateMetadata as dnsMeta } from '@/app/(dash)/admin/dns/page';
import SystemPage, { generateMetadata as systemMeta } from '@/app/(dash)/admin/system/page';
import { loadHealth } from '@/lib/admin/health';
import NsPage from '@/app/(dash)/admin/ns/page';
import MxPage from '@/app/(dash)/admin/mx/page';
import NamesPage from '@/app/(dash)/admin/names/page';
import { getReportDetail, listReportsPage } from '@/lib/admin/reports';

const sp = (v: Record<string, string> = {}) => ({ searchParams: Promise.resolve(v) });
const PAGES: [string, string, () => Promise<React.ReactElement>, string][] = [
  ['overview', '/admin', () => OverviewPage(), 'Overview'],
  ['reports', '/admin/reports?status=all', () => ReportsPage(sp({ status: 'all' })), 'Reports'],
  ['report', '/admin/reports/7', () => ReportPage({ params: Promise.resolve({ id: '7' }) }), 'Report 7'],
  ['queue', '/admin/queue?type=mx', () => QueuePage(sp({ type: 'mx' })), 'Requests'],
  ['dns', '/admin/dns', () => DnsPage(sp()), 'DNS and journal'],
  ['system', '/admin/system', () => SystemPage(), 'System'],
];
const OLD: [string, () => Promise<unknown>, string][] = [
  ['/admin/ns', () => NsPage(), '/admin/queue?type=ns'],
  ['/admin/mx', () => MxPage(), '/admin/queue?type=mx'],
  ['/admin/names', () => NamesPage(), '/admin/queue?type=name'],
];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
let fetchMock: ReturnType<typeof vi.fn>;
const admin = () => {
  h.session = { user: { id: 1, login: 'boss' } };
};

beforeEach(() => {
  setFakeAdmins(1);
  h.session = null;
  h.desk = null;
  h.getDeps.mockClear();
  h.refresh.mockClear();
  RUNS.list = [];
  fetchMock = vi.fn(async () => json({ ok: true }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('admin operations pages: access', () => {
  it.each(PAGES)('%s: sign-in with its own path, 404 for a non-admin; nothing else is read', async (_n, path, load) => {
    await expect(load()).rejects.toThrow(`NEXT_REDIRECT /signin?callbackUrl=${encodeURIComponent(path)}`);
    h.session = { user: { id: 2, login: 'someone' } };
    await expect(load()).rejects.toThrow('NEXT_NOT_FOUND');
    // Only the admins lookup for the signed-in account; nothing the page shows is read.
    expect(h.getDeps).toHaveBeenCalledTimes(1);
  });

  it.each(PAGES)('%s: one h1 for an admin', async (_n, _p, load, title) => {
    admin();
    render(await load());
    expect(screen.getAllByRole('heading', { level: 1 }).map((e) => e.textContent)).toEqual([title]);
  });

  it('every page is noindex; only an admin gets its "Admin: …" title, anyone else the 404 title', async () => {
    const metas = [overviewMeta, reportsMeta, reportMeta, queueMeta, dnsMeta, systemMeta];
    for (const m of metas) expect(await m()).toEqual({ title: 'Page not found', robots: { index: false, follow: false } });
    h.session = { user: { id: 2, login: 'someone' } };
    for (const m of metas) expect((await m()).title).toBe('Page not found');
    admin();
    for (const m of metas) {
      const meta = await m();
      expect(meta.robots).toEqual({ index: false, follow: false });
      expect(String(meta.title)).toMatch(/^Admin: /);
    }
  });

  it.each(OLD)('%s: 404 for a non-admin, sign-in when signed out, 307 to the queue tab for an admin', async (path, load, to) => {
    await expect(load()).rejects.toThrow(`NEXT_REDIRECT /signin?callbackUrl=${encodeURIComponent(path)}`);
    h.session = { user: { id: 2, login: 'someone' } };
    await expect(load()).rejects.toThrow('NEXT_NOT_FOUND');
    admin();
    await expect(load()).rejects.toThrow(`NEXT_REDIRECT ${to}`);
  });

  it('a report id that is not a number is a 404 (after the admin check)', async () => {
    admin();
    await expect(ReportPage({ params: Promise.resolve({ id: '7x' }) })).rejects.toThrow('NEXT_NOT_FOUND');
    vi.mocked(getReportDetail).mockResolvedValueOnce(null);
    await expect(ReportPage({ params: Promise.resolve({ id: '8' }) })).rejects.toThrow('NEXT_NOT_FOUND');
  });
});

describe('Overview', () => {
  it('one list of what needs you, each with a button; a system problem says "Open System"', async () => {
    admin();
    render(await OverviewPage());
    const needs = screen.getByRole('region', { name: 'Needs you' });
    expect(within(needs).getAllByRole('listitem')[0]).toHaveTextContent(/^Urgent: 1 abuse report is open\.Review reports$/);
    expect(within(needs).getByRole('link', { name: 'Review reports' })).toHaveAttribute('href', '/admin/reports');
    expect(within(needs).getByRole('link', { name: 'Open Email' })).toHaveAttribute('href', '/admin/mail');
    expect(within(needs).getByText('Desk intake not configured.')).toBeInTheDocument();
    expect(within(needs).getByRole('link', { name: 'Open System' })).toHaveAttribute('href', '/admin/system');
    // No second callout or table for open reports: the list item is the one place.
    expect(screen.getAllByText(/abuse reports? (is|are) open/)).toHaveLength(1);
    expect(screen.queryByRole('region', { name: 'Open reports table' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Take down' })).toBeNull();
  });

  it('three totals only: live pods, users this week, open requests', async () => {
    admin();
    render(await OverviewPage());
    const totals = screen.getByRole('group', { name: 'Totals' });
    expect(within(totals).getAllByRole('term').map((t) => t.textContent)).toEqual(['Pods', 'Users', 'Open requests']);
    expect(totals).toHaveTextContent('2');
    expect(totals).toHaveTextContent('3 in total');
    expect(totals).toHaveTextContent('9 in total');
    expect(totals).toHaveTextContent('0 MX, 1 NS, 0 name');
  });

  it('waiting and recent stay; nothing technical: no health, no jobs, no DB time, no cards, no pods by status', async () => {
    admin();
    render(await OverviewPage());
    expect(screen.getByRole('link', { name: 'Open the queue' })).toHaveAttribute('href', '/admin/queue');
    expect(screen.getByRole('region', { name: 'Recent activity' })).toHaveTextContent('report dismiss');
    expect(screen.queryByRole('region', { name: 'System health' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Scheduled jobs' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Pods by status' })).toBeNull();
    expect(screen.queryByText(/ms\b/)).toBeNull();
    expect(screen.queryByText('Dry-run on')).toBeNull();
    expect(screen.queryByRole('link', { name: /^DNS and journal/ })).toBeNull();
    expect(screen.queryByText(/Register export/)).toBeNull();
  });

  it('nothing to do: one calm line', async () => {
    admin();
    const { loadOverview } = await import('@/lib/admin/overview');
    vi.mocked(loadOverview).mockResolvedValueOnce({ ...overview(), needs: [] });
    render(await OverviewPage());
    const needs = screen.getByRole('region', { name: 'Needs you' });
    expect(needs).toHaveTextContent(/^Needs you\s*Nothing needs you\.$/);
    expect(within(needs).queryAllByRole('link')).toHaveLength(0);
  });
});

describe('System', () => {
  it('problems on top (no link back to itself), the health list with the DNS journal link, and the jobs table', async () => {
    admin();
    render(await SystemPage());
    const problems = screen.getByRole('region', { name: 'Problems' });
    expect(within(problems).getByText('DNS sync failed (http_500).')).toBeInTheDocument();
    expect(within(problems).getByText('Desk intake not configured.')).toBeInTheDocument();
    expect(within(problems).getByRole('link', { name: 'Open Email' })).toHaveAttribute('href', '/admin/mail');
    expect(within(problems).queryByRole('link', { name: 'Open System' })).toBeNull();
    const healthPanel = screen.getByRole('region', { name: 'System health' });
    expect(within(healthPanel).getByText('OK · 4 ms')).toBeInTheDocument();
    expect(within(healthPanel).getByText('Dry-run on')).toBeInTheDocument();
    expect(within(healthPanel).getByText('Desk intake not configured')).toBeInTheDocument();
    // Short dates ("28 Feb"), the full date in the title.
    expect(within(healthPanel).getByTitle('2027-02-28')).toHaveTextContent('28 Feb');
    expect(within(healthPanel).getByText('OneDrive backup: off (mail is not connected).')).toBeInTheDocument();
    // The link's name starts with what it shows (the sync state), then where it goes.
    expect(within(healthPanel).getByRole('link', { name: /\(open DNS and journal\)$/ })).toHaveAttribute('href', '/admin/dns');
    // The AI page check: on, this month's spend against the cap.
    expect(within(healthPanel).getByText('AI page check')).toBeInTheDocument();
    expect(within(healthPanel).getByText('On')).toBeInTheDocument();
    expect(healthPanel).toHaveTextContent('$1.25 of $10.00 this month · 42 checks');
    const jobs = screen.getByRole('region', { name: 'Scheduled jobs' });
    expect(jobs).toHaveTextContent('http_500');
    expect(within(jobs).getByRole('link', { name: 'DNS sync' })).toHaveAttribute('href', '/admin/dns');
  });

  it('Desk with failed deliveries says Failing, never OK in a red badge', async () => {
    admin();
    vi.mocked(loadHealth).mockResolvedValueOnce({
      ...health(),
      desk: { configured: true, pending: 1, oldestPendingAt: null, gaveUp: 3, lastSentAt: null, lastError: null },
    });
    render(await SystemPage());
    const panel = screen.getByRole('region', { name: 'System health' });
    expect(within(panel).getByText('Failing')).toBeInTheDocument();
    expect(within(panel).getByText('1 waiting · 3 failed')).toBeInTheDocument();
  });

  it('all fine: a calm line instead of problems', async () => {
    admin();
    vi.mocked(loadHealth).mockResolvedValueOnce({
      ...health(),
      cron: health().cron!.map((j) => ({ ...j, state: 'ok' as const })),
      mail: { state: 'connected', failing: false } as Overview['health']['mail'],
      desk: { configured: true, pending: 0, oldestPendingAt: null, gaveUp: 0, lastSentAt: null, lastError: null },
    });
    render(await SystemPage());
    expect(screen.getByText('All checks are OK.')).toBeInTheDocument();
    // Desk: "OK" and only the waiting count while nothing failed.
    const calm = screen.getByRole('region', { name: 'System health' });
    expect(within(calm).getByText('0 waiting')).toBeInTheDocument();
    expect(within(calm).queryByText(/gave up|failed/)).toBeNull();
    expect(within(calm).queryByText('Failing')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Problems' })).toBeNull();
  });

  it('parts that are not readable say so; the page still draws', async () => {
    admin();
    vi.mocked(loadHealth).mockResolvedValueOnce({ ...health(), db: { ok: false, ms: null }, cron: null, backup: null, mail: null, oneDrive: null, desk: null });
    render(await SystemPage());
    const healthPanel = screen.getByRole('region', { name: 'System health' });
    expect(within(healthPanel).getByText('Not answering')).toBeInTheDocument();
    expect(within(healthPanel).getAllByText('Not readable')).toHaveLength(5);
    expect(screen.getByText('Job runs are not readable right now.')).toBeInTheDocument();
    const problems = screen.getByRole('region', { name: 'Problems' });
    expect(within(problems).getByText('The database is not answering.')).toBeInTheDocument();
    expect(within(problems).getByText('Cron job runs are not readable.')).toBeInTheDocument();
  });
});

describe('Report actions (report page)', () => {
  it('take down needs a reason; the API gets it; the page refreshes', async () => {
    admin();
    render(await ReportPage({ params: Promise.resolve({ id: '7' }) }));
    fireEvent.click(screen.getByRole('button', { name: 'Take down' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Take down alice.podu.dev?' });
    const confirm = within(dialog).getByRole('button', { name: 'Take down alice' });
    expect(confirm).toBeDisabled();
    const box = within(dialog).getByLabelText('Reason (sent to the owner)');
    expect(box).toHaveFocus();
    fireEvent.change(box, { target: { value: 'ab' } });
    expect(confirm).toBeDisabled();
    fireEvent.change(box, { target: { value: '  Phishing page for a bank  ' } });
    expect(confirm).toBeEnabled();
    fireEvent.click(confirm);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/admin/reports/7/takedown');
    expect(JSON.parse(String(init.body))).toEqual({ note: 'Phishing page for a bank', ban: false });
    await waitFor(() => expect(h.refresh).toHaveBeenCalled());
    expect(await screen.findByText(/Taken down\. The owner is emailed/)).toBeInTheDocument();
  });

  it('dismiss needs a note; an API error shows in the dialog and nothing refreshes', async () => {
    admin();
    fetchMock.mockResolvedValueOnce(json({ error: 'This report has already been decided.' }, 409));
    render(await ReportPage({ params: Promise.resolve({ id: '7' }) }));
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    const dialog = screen.getByRole('dialog', { name: 'Dismiss the report about alice.podu.dev?' });
    fireEvent.change(within(dialog).getByLabelText('Note (kept with the report)'), { target: { value: 'Not abuse' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Dismiss report' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('This report has already been decided.');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/admin/reports/7/dismiss');
    expect(JSON.parse(String(init.body))).toEqual({ note: 'Not abuse' });
    expect(h.refresh).not.toHaveBeenCalled();
  });
});

describe('Reports', () => {
  it('status tabs with counts, sort links, pager; reporter details escaped; each row links to its page', async () => {
    admin();
    const { container } = render(await ReportsPage(sp({ status: 'all' })));
    const tabs = screen.getByRole('navigation', { name: 'Report status' });
    expect(within(tabs).getByRole('link', { name: 'Open 30' })).toHaveAttribute('href', '/admin/reports');
    expect(within(tabs).getByRole('link', { name: 'All 33' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: /^Pod/ })).toHaveAttribute('href', '/admin/reports?status=all&sort=pod&dir=asc');
    expect(screen.getByRole('columnheader', { name: /Received/ })).toHaveAttribute('aria-sort', 'descending');
    expect(screen.getByRole('link', { name: 'Next page' })).toHaveAttribute('href', '/admin/reports?status=all&page=2');
    expect(screen.getByText('1–25 of 30')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Review report 7 about alice.podu.dev' })).toHaveAttribute('href', '/admin/reports/7');
    expect(container.querySelector('script')).toBeNull();
    expect(vi.mocked(listReportsPage).mock.calls[0][1]).toEqual({ status: 'all', sort: 'received', dir: 'desc', page: 1 });
  });

  it('empty open list shows the empty state', async () => {
    admin();
    vi.mocked(listReportsPage).mockResolvedValueOnce(page({ rows: [], total: 0, counts: { open: 0, actioned: 0, dismissed: 0 } }));
    render(await ReportsPage(sp()));
    expect(screen.getByRole('heading', { name: 'No open reports' })).toBeInTheDocument();
  });
});

describe('Report detail', () => {
  it('report fields with the reporter email, pod now with a Pods link, desk deliveries and the not-configured note', async () => {
    admin();
    render(await ReportPage({ params: Promise.resolve({ id: '7' }) }));
    expect(screen.getByText('reporter@example.com')).toBeInTheDocument();
    expect(screen.getByText('<script>alert(1)</script> fake bank login')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open pod' })).toHaveAttribute('href', '/admin/pods/alice');
    expect(screen.getByText('Desk intake not configured.')).toBeInTheDocument();
    const desk = screen.getByRole('region', { name: 'Desk deliveries table' });
    expect(desk).toHaveTextContent('New report');
    expect(desk).toHaveTextContent('Queued');
    expect(desk).toHaveTextContent('intake not configured');
    expect(screen.getByRole('button', { name: 'Take down and ban' })).toBeInTheDocument();
  });

  it('take down and ban needs the reason and the typed login', async () => {
    admin();
    render(await ReportPage({ params: Promise.resolve({ id: '7' }) }));
    fireEvent.click(screen.getByRole('button', { name: 'Take down and ban' }));
    const dialog = screen.getByRole('alertdialog');
    const confirm = within(dialog).getByRole('button', { name: 'Take down and ban @octo' });
    fireEvent.change(within(dialog).getByLabelText('Reason (sent to the owner)'), { target: { value: 'Repeated phishing' } });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('Type octo to confirm the ban'), { target: { value: 'octo' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body))).toEqual({ note: 'Repeated phishing', ban: true });
  });

  it('a decided report shows the decision and its queued desk status row, no actions; configured desk: no warning', async () => {
    admin();
    h.desk = { url: 'https://desk.example.test', secret: 'x'.repeat(40) };
    vi.mocked(getReportDetail).mockResolvedValueOnce(
      detail({
        report: { ...REPORT, status: 'dismissed', decidedBy: '@boss', decisionNote: 'Not abuse', resolvedAt: NOW_ISO },
        desk: [
          { kind: 'report', decision: null, delivery: 'sent', attempts: 1, queuedAt: NOW_ISO, sentAt: NOW_ISO, gaveUpAt: null, nextAttemptAt: null, lastError: null },
          { kind: 'status', decision: 'dismissed', delivery: 'queued', attempts: 0, queuedAt: NOW_ISO, sentAt: null, gaveUpAt: null, nextAttemptAt: NOW_ISO, lastError: null },
        ],
      }),
    );
    render(await ReportPage({ params: Promise.resolve({ id: '7' }) }));
    expect(screen.queryByRole('button', { name: 'Take down' })).toBeNull();
    expect(screen.getByText('Not abuse')).toBeInTheDocument();
    expect(screen.queryByText('Desk intake not configured.')).toBeNull();
    const rows = within(screen.getByRole('region', { name: 'Desk deliveries table' })).getAllByRole('row').slice(1);
    expect((rows as HTMLTableRowElement[]).map((r) => [r.cells[0].textContent, r.cells[1].textContent])).toEqual([['New report', 'Sent'], ['Decision: dismissed', 'Queued']]);
  });

  it('no pod with the name: only Dismiss', async () => {
    admin();
    vi.mocked(getReportDetail).mockResolvedValueOnce(detail({ report: { ...REPORT, podStatus: null, owner: null }, pod: null }));
    render(await ReportPage({ params: Promise.resolve({ id: '7' }) }));
    expect(screen.queryByRole('button', { name: /Take down/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeInTheDocument();
    expect(screen.getByText(/No pod has this name now/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Find in Pods' })).toHaveAttribute('href', '/admin/pods?q=alice');
  });
});

describe('Requests queue', () => {
  it('all open: oldest first, type badges, counts per tab, the checks; the decided one is not here', async () => {
    admin();
    const { container } = render(await QueuePage(sp()));
    const heads = screen.getAllByRole('heading', { level: 2 }).map((e) => e.textContent);
    expect(heads).toEqual(['carol.podu.dev, Email (MX)', 'alice.podu.dev, Nameservers (NS)', 'ali.podu.dev, Reserved name']);
    const tabs = screen.getByRole('navigation', { name: 'Request type' });
    expect(within(tabs).getByRole('link', { name: 'All open 3' })).toHaveAttribute('aria-current', 'page');
    expect(within(tabs).getByRole('link', { name: 'Email (MX) 1' })).toHaveAttribute('href', '/admin/queue?type=mx');
    expect(within(tabs).getByRole('link', { name: 'Decided' })).toHaveAttribute('href', '/admin/queue?type=decided');
    expect(screen.getByText('Zoho <Mail>')).toBeInTheDocument();
    expect(container.querySelector('mail')).toBeNull();
    expect(container.querySelector('pre')).toHaveTextContent('MX 10 mx.zoho.eu');
    expect(screen.getByText('ns1.example.com resolves')).toBeInTheDocument();
    expect(screen.getByText('ns2.example.com does not resolve')).toBeInTheDocument();
    expect(screen.getByText('Two-letter name')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve for this user' })).toBeInTheDocument();
    expect(screen.queryByText('zz')).toBeNull();
  });

  it('the requested records block scrolls sideways on a phone, so it is keyboard-focusable and named (axe scrollable-region-focusable)', async () => {
    admin();
    const { container } = render(await QueuePage(sp()));
    const blocks = [...container.querySelectorAll('pre')];
    expect(blocks).toHaveLength(2);
    for (const pre of blocks) expect(pre).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('region', { name: 'Requested MX records for carol.podu.dev' }).tagName).toBe('PRE');
    expect(screen.getByRole('region', { name: 'Requested NS records for alice.podu.dev' }).tagName).toBe('PRE');
  });

  it('reject with no note: an error, focus on the note, no request', async () => {
    admin();
    render(await QueuePage(sp({ type: 'mx' })));
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Write a note of at least 3 characters to reject.');
    expect(screen.getByLabelText('Note to the owner')).toHaveFocus();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reject with the brand preset sends the note to the reject API; approve with no note sends {}', async () => {
    admin();
    render(await QueuePage(sp({ type: 'ns' })));
    fireEvent.click(screen.getByRole('button', { name: BRAND_REFUSAL.label }));
    expect(screen.getByLabelText('Note to the owner')).toHaveValue(BRAND_REFUSAL.note);
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][0]).toBe('/api/admin/ns-requests/3/reject');
    expect(JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body))).toEqual({ note: BRAND_REFUSAL.note });
    await waitFor(() => expect(h.refresh).toHaveBeenCalledTimes(1));

    fireEvent.change(screen.getByLabelText('Note to the owner'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(fetchMock.mock.calls[1][0]).toBe('/api/admin/ns-requests/3/approve');
    expect(JSON.parse(String((fetchMock.mock.calls[1] as [string, RequestInit])[1].body))).toEqual({});
  });

  it('a name request: note for the requester, API error shown', async () => {
    admin();
    fetchMock.mockResolvedValueOnce(json({ error: 'The user is at their pod limit.' }, 409));
    render(await QueuePage(sp({ type: 'name' })));
    fireEvent.change(screen.getByLabelText('Note to the requester'), { target: { value: 'Welcome' } });
    fireEvent.click(screen.getByRole('button', { name: 'Approve for this user' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The user is at their pod limit.');
    expect(fetchMock.mock.calls[0][0]).toBe('/api/admin/name-requests/5/approve');
    expect(JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body))).toEqual({ note: 'Welcome' });
  });

  it('decided: the decision, no buttons', async () => {
    admin();
    render(await QueuePage(sp({ type: 'decided' })));
    expect(screen.getByText('Rejected')).toBeInTheDocument();
    expect(screen.getByText('Requester is banned')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Approve|Reject/ })).toBeNull();
  });

  it('nothing waiting: the empty state', async () => {
    admin();
    const { loadQueue } = await import('@/lib/admin/queue');
    vi.mocked(loadQueue).mockResolvedValueOnce([]);
    render(await QueuePage(sp()));
    expect(screen.getByRole('heading', { name: 'Nothing waiting' })).toBeInTheDocument();
  });
});

describe('DNS and journal', () => {
  it('problems with Re-sync where allowed, shared sets, the journal with search and pager', async () => {
    admin();
    RUNS.list = [run('sync', { lastSummary: { ok: true, budget: 90, requests: 12, pending: { tried: 2, active: 1, failed: 1, permanent: 1 }, drift: 'not-due' } })];
    render(await DnsPage(sp({ q: 'alice', type: 'CNAME', page: '2' })));
    expect(screen.getByText('Refused for good')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Re-sync alice.podu.dev' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Re-sync gone.podu.dev' })).toBeNull();
    expect(screen.getByText('Waiting for the sync')).toBeInTheDocument();
    expect(screen.getByText('12 of 90')).toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: 'Search name, value or pod' })).toHaveValue('alice');
    expect(screen.getByRole('combobox', { name: 'Record type' })).toHaveValue('CNAME');
    expect(screen.getByText('Pod 99, gone')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Previous page' })).toHaveAttribute('href', '/admin/dns?q=alice&type=CNAME#journal');
    expect(screen.getByRole('link', { name: 'Next page' })).toHaveAttribute('href', '/admin/dns?q=alice&type=CNAME&page=3#journal');
    expect(screen.getByText('51–100 of 120')).toBeInTheDocument();
  });

  it('Re-sync posts to the existing API and refreshes; an error is announced', async () => {
    admin();
    render(await DnsPage(sp()));
    fireEvent.click(screen.getByRole('button', { name: 'Re-sync alice.podu.dev' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(fetchMock.mock.calls[0][0]).toBe('/api/admin/pods/alice/resync');
    await waitFor(() => expect(h.refresh).toHaveBeenCalledTimes(1));
    fetchMock.mockResolvedValueOnce(json({ error: 'Only a live, pending, broken or reserved pod can be re-synced.' }, 409));
    fireEvent.click(screen.getByRole('button', { name: 'Re-sync alice.podu.dev' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Only a live');
  });
});
