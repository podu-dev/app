/**
 * Admin pages: Pods (list + one pod), Users, Reserved names, Audit log, Email. Access (sign-in, non-admin 404 with
 * no data read, metadata that never names the page for a non-admin), rendering, and the action wiring (reasons, typed
 * confirm, the right API with the right body).
 */
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setFakeAdmins } from '../helpers/session';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { PodPage as PodList } from '@/lib/admin/pod-list';
import type { AdminPodDetail } from '@/lib/admin/pod-detail';
import type { UserPage } from '@/lib/admin/users';
import type { AuditPage as AuditList } from '@/lib/admin/audit';

const h = vi.hoisted(() => ({
  session: null as null | { user: { id: number; login: string } },
  getDeps: vi.fn(() => ({ db: {} })),
  refresh: vi.fn(),
  push: vi.fn(),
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
  useRouter: () => ({ refresh: h.refresh, push: h.push }),
  usePathname: () => '/admin/pods/alice',
}));

const NOW_ISO = new Date().toISOString();
const IN3 = new Date(Date.now() + 3 * 86_400_000).toISOString();
const counts = { all: 3, reserved: 1, 'setting-up': 0, live: 1, 'not-reaching': 0, 'needs-attention': 0, suspended: 1, deleting: 0 };
const podPage = (): PodList => ({
  total: 30,
  page: 1,
  pageSize: 25,
  counts,
  rows: [
    { id: 1, name: 'alice', owner: 'octo', ownerBanned: false, host: 'vercel', pointsAt: { type: 'CNAME', value: 'e4cc5786ce828de3.vercel-dns-017.com' }, status: 'active', state: { key: 'live', label: 'Live', tone: 'ok' }, reservedUntil: null, createdAt: NOW_ISO, hasDnsError: false, aiFlagged: false },
    { id: 2, name: 'fresh', owner: 'octo', ownerBanned: false, host: null, pointsAt: null, status: 'reserved', state: { key: 'reserved', label: 'Reserved · not pointed yet', tone: 'info', daysLeft: 3 }, reservedUntil: IN3, createdAt: NOW_ISO, hasDnsError: false, aiFlagged: false },
    { id: 3, name: 'gone', owner: 'bad', ownerBanned: true, host: 'vercel', pointsAt: { type: 'CNAME', value: 'x.example.com' }, status: 'suspended', state: { key: 'suspended', label: 'Taken down', tone: 'danger' }, reservedUntil: null, createdAt: NOW_ISO, hasDnsError: false, aiFlagged: false },
    { id: 4, name: 'deleg', owner: 'octo', ownerBanned: false, host: 'ns', pointsAt: { type: 'NS', value: 'ns1.example-dns.com, ns2.example-dns.com' }, status: 'active', state: { key: 'live', label: 'Live', tone: 'ok' }, reservedUntil: null, createdAt: NOW_ISO, hasDnsError: false, aiFlagged: false },
  ],
});
const detail = (over: Partial<AdminPodDetail> = {}): AdminPodDetail => ({
  pod: {
    id: 1, name: 'alice', host: 'vercel', status: 'active', state: { key: 'live', label: 'Live', tone: 'ok' }, records: { '@': { CNAME: 'cname.vercel-dns.com' } },
    createdAt: NOW_ISO, updatedAt: NOW_ISO, pointedAt: NOW_ISO, reservedUntil: null, dnsSyncedAt: NOW_ISO, dnsError: null, lastScan: { at: NOW_ISO, safe_browsing: false, resolves: true, reaches: true }, brokenSince: null, aiCheck: null,
  },
  owner: { id: 9, login: 'octo', banned: false, podLimit: null, pods: 1 },
  records: [{ name: 'alice', type: 'CNAME', value: 'cname.vercel-dns.com', sync: { kind: 'live' } }],
  journaled: true,
  journal: [{ id: 1, type: 'CNAME', name: 'alice', value: 'cname.vercel-dns.com', writtenAt: NOW_ISO }],
  shared: [{ id: 5, preset: 'vercel', name: '_vercel.podu.dev', value: 'vc-domain-verify=alice.podu.dev,1a2b', expiresAt: IN3 }],
  reports: [{ id: 7, reason: 'phishing', status: 'open', createdAt: NOW_ISO }],
  requests: [{ kind: 'mx', id: 4, status: 'open', summary: 'Zoho: mx.zoho.eu', reason: 'team', createdAt: NOW_ISO, decidedAt: null, decidedBy: null, note: null }],
  audit: [{ id: 50, at: NOW_ISO, actor: '@boss', userId: 1, action: 'takedown', podName: 'alice', before: { note: '<b>x</b>' }, after: { reason: 'admin', note: '<b>bad</b>' } }],
  actions: { resync: true, takedown: true, restore: false, release: false },
  ...over,
});
const userPage = (): UserPage => ({
  total: 3,
  page: 1,
  pageSize: 25,
  rows: [
    { id: 9, login: 'octo', accountCreated: '2020-01-01T00:00:00.000Z', joinedAt: NOW_ISO, lastLoginAt: NOW_ISO, pods: 2, podLimit: 10, podLimitReason: 'club', effectiveLimit: 10, banned: false, bannedAt: null, banReason: null, admin: false, adminVia: null, providers: [{ provider: 'github', login: 'octo' }, { provider: 'gitlab', login: 'octo-on-gitlab-with-a-very-long-name' }], ageProvider: 'gitlab' },
    { id: 11, login: 'spammer', accountCreated: '2026-10-01T00:00:00.000Z', joinedAt: NOW_ISO, lastLoginAt: null, pods: 0, podLimit: null, podLimitReason: null, effectiveLimit: 5, banned: true, bannedAt: NOW_ISO, banReason: 'Spam pages', admin: false, adminVia: null, providers: [{ provider: 'github', login: 'spammer' }], ageProvider: 'github' },
    { id: 12, login: 'quiet', accountCreated: '2021-05-01T00:00:00.000Z', joinedAt: NOW_ISO, lastLoginAt: NOW_ISO, pods: 0, podLimit: null, podLimitReason: null, effectiveLimit: 5, banned: false, bannedAt: null, banReason: null, admin: true, adminVia: 'github', providers: [{ provider: 'gitlab', login: 'quiet' }], ageProvider: null },
  ],
});
const auditPage = (): AuditList => ({
  total: 120,
  page: 1,
  pageSize: 50,
  logins: new Map([[11, 'spammer']]),
  rows: [
    { id: 2, at: NOW_ISO, actor: '@boss', userId: 1, action: 'ban', podName: null, before: null, after: { reason: 'ban', note: 'Spam pages', user: 11, pods: [] } },
    { id: 1, at: NOW_ISO, actor: '@boss', userId: 1, action: 'takedown', podName: 'alice', before: { records: { secret: 'token' } }, after: { reason: 'admin', note: '<script>x</script>' } },
  ],
});

vi.mock('@/lib/admin/pod-list', async (orig) => ({ ...(await orig<typeof import('@/lib/admin/pod-list')>()), listPodsPage: vi.fn(async () => podPage()) }));
vi.mock('@/lib/admin/pod-detail', () => ({ getAdminPodDetail: vi.fn(async (_d: unknown, name: string) => (name === 'alice' ? detail() : null)) }));
vi.mock('@/lib/admin/users', async (orig) => ({ ...(await orig<typeof import('@/lib/admin/users')>()), listUsersPage: vi.fn(async () => userPage()) }));
vi.mock('@/lib/admin/audit', async (orig) => ({ ...(await orig<typeof import('@/lib/admin/audit')>()), listAuditPage: vi.fn(async () => auditPage()) }));
vi.mock('@/lib/admin/reserved', async (orig) => ({
  ...(await orig<typeof import('@/lib/admin/reserved')>()),
  listOverrides: vi.fn(async () => [
    { name: 'bank', action: 'add', reason: 'Phishing magnet', match: 'token', createdAt: NOW_ISO, category: 'brand' },
    { name: 'oldrow', action: 'add', reason: 'Kept for a partner', match: 'exact', createdAt: NOW_ISO, category: null },
    { name: 'github', action: 'allow', reason: 'Owner approved', match: 'exact', createdAt: NOW_ISO, category: null },
  ]),
  checkReservedName: vi.fn(async (_d: unknown, name: string) => ({ name, verdict: { kind: 'blocked', message: "That name isn't allowed." }, rule: 'lookalike', override: null, pod: null, openRequest: false })),
}));
vi.mock('@/lib/mail/connection', () => ({
  getMailStatus: vi.fn(async () => ({ state: 'connected', mailbox: 'hello@podu.dev', connectedAt: NOW_ISO, lastOkAt: null, lastErrorAt: null, lastErrorCode: null, sendAsDenied: false, failing: false, problem: null, expectedMailbox: 'hello@podu.dev', linked: true, authUrlMissing: false })),
}));

import PodsPage, { generateMetadata as podsMeta } from '@/app/(dash)/admin/pods/page';
import PodPage, { generateMetadata as podMeta } from '@/app/(dash)/admin/pods/[name]/page';
import UsersPage, { generateMetadata as usersMeta } from '@/app/(dash)/admin/users/page';
import AuditPage, { generateMetadata as auditMeta } from '@/app/(dash)/admin/audit/page';
import ReservedPage, { generateMetadata as reservedMeta } from '@/app/(dash)/admin/reserved/page';
import MailPage, { generateMetadata as mailMeta } from '@/app/(dash)/admin/mail/page';
import AdminError from '@/app/(dash)/admin/error';
import { getAdminPodDetail } from '@/lib/admin/pod-detail';
import { listPodsPage } from '@/lib/admin/pod-list';

const sp = (v: Record<string, string> = {}) => ({ searchParams: Promise.resolve(v) });
const pod = (name = 'alice') => ({ params: Promise.resolve({ name }) });
const PAGES: [string, string, () => Promise<React.ReactElement>][] = [
  ['pods', '/admin/pods', () => PodsPage(sp())],
  ['pod', '/admin/pods/alice', () => PodPage(pod())],
  ['users', '/admin/users', () => UsersPage(sp())],
  ['audit', '/admin/audit', () => AuditPage(sp())],
  ['reserved', '/admin/reserved', () => ReservedPage(sp())],
  ['mail', '/admin/mail', () => MailPage(sp())],
];
const METAS: [string, () => Promise<{ title?: unknown; robots?: unknown }>, string][] = [
  ['pods', () => podsMeta(), 'Admin: Pods'],
  ['pod', () => podMeta(pod()), 'Admin: alice.podu.dev'],
  ['users', () => usersMeta(), 'Admin: Users'],
  ['audit', () => auditMeta(), 'Admin: Audit log'],
  ['reserved', () => reservedMeta(), 'Admin: Reserved names'],
  ['mail', () => mailMeta(), 'Admin: Email'],
];
const admin = () => {
  h.session = { user: { id: 1, login: 'boss' } };
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
let fetchMock: ReturnType<typeof vi.fn>;
const lastCall = () => {
  const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
  return { url, body: JSON.parse(String(init.body)) };
};

beforeEach(() => {
  h.session = null;
  h.getDeps.mockClear();
  h.refresh.mockClear();
  h.push.mockClear();
  setFakeAdmins(1);
  fetchMock = vi.fn(async () => json({ ok: true }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('access', () => {
  it.each(PAGES)('%s: sign-in with its path when signed out, 404 for a non-admin; nothing else is read', async (_n, path, load) => {
    await expect(load()).rejects.toThrow(`NEXT_REDIRECT /signin?callbackUrl=${encodeURIComponent(path)}`);
    h.session = { user: { id: 2, login: 'someone' } };
    await expect(load()).rejects.toThrow('NEXT_NOT_FOUND');
    // Only the admins lookup for the signed-in account; nothing the page shows is read.
    expect(h.getDeps).toHaveBeenCalledTimes(1);
  });

  it.each(METAS)('%s metadata: the 404 title unless the viewer is an admin; always noindex', async (_n, meta, title) => {
    expect(await meta()).toEqual({ title: 'Page not found', robots: { index: false, follow: false } });
    h.session = { user: { id: 2, login: 'someone' } };
    expect((await meta()).title).toBe('Page not found');
    admin();
    expect(await meta()).toMatchObject({ title, robots: { index: false, follow: false } });
  });

  it.each(PAGES)('%s: one h1 for an admin', async (_n, _p, load) => {
    admin();
    render(await load());
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });

  it('an unknown or malformed pod name is a 404', async () => {
    admin();
    await expect(PodPage(pod('nobody'))).rejects.toThrow('NEXT_NOT_FOUND');
    await expect(PodPage(pod('-bad-'))).rejects.toThrow('NEXT_NOT_FOUND');
  });
});

describe('error boundary', () => {
  it('the error state with Try again, and never the error text', () => {
    const reset = vi.fn();
    render(<AdminError error={Object.assign(new Error('connect ECONNREFUSED db.internal:5432'), { digest: 'x' })} reset={reset} />);
    expect(screen.getByRole('alert')).toHaveTextContent("This page didn't load");
    expect(document.body.textContent).not.toMatch(/ECONNREFUSED|5432|admin/i);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(reset).toHaveBeenCalled();
    expect(h.refresh).toHaveBeenCalled();
  });
});

describe('Pods list', () => {
  it('search, status (with counts) and sort keep the query; reserved rows show the countdown; rows link to the pod page', async () => {
    admin();
    render(await PodsPage(sp({ q: 'al', state: 'reserved' })));
    expect(screen.getByRole('searchbox', { name: 'Search pod name or @owner' })).toHaveValue('al');
    // The status filter is a row of tabs with counts; the search form keeps the chosen status.
    expect(screen.queryByRole('combobox', { name: 'Status' })).toBeNull();
    const tabs = screen.getByRole('navigation', { name: 'Pod status' });
    expect(tabs.className).toMatch(/scroll/); // eight tabs: they scroll sideways on phones instead of squeezing
    expect(within(tabs).getAllByRole('link').map((a) => a.textContent)).toEqual([
      'All3 pods',
      'Live1 pod',
      'Reserved1 pod',
      'Setting up0 pods',
      'Not reaching site0 pods',
      'Needs attention0 pods',
      'Taken down1 pod',
      'Releasing0 pods',
    ]);
    expect(within(tabs).getByRole('link', { name: 'Reserved 1 pod' })).toHaveAttribute('aria-current', 'page');
    expect(within(tabs).getByRole('link', { name: 'Taken down 1 pod' })).toHaveAttribute('href', '/admin/pods?q=al&state=suspended');
    expect(within(tabs).getByRole('link', { name: 'All 3 pods' })).toHaveAttribute('href', '/admin/pods?q=al');
    expect(document.querySelector('form[role="search"] input[type="hidden"][name="state"]')).toHaveValue('reserved');
    const table = screen.getByRole('region', { name: 'Pods table' });
    // Short: the chip says "Reserved", the line only the days left; the release date is in its title.
    expect(within(table).getByText('3 days left')).toHaveAttribute('title', expect.stringMatching(/^Releases /));
    expect(within(table).queryByText(/not pointed yet/)).toBeNull();
    expect(within(table).getByText('Reserved')).toBeInTheDocument();
    // A taken-down pod has no target line: its status says why.
    expect(within(table).queryByText('Records removed')).toBeNull();
    // Nameservers keep their prefix; only the value is cut.
    expect(within(table).getByTitle('ns1.example-dns.com, ns2.example-dns.com')).toHaveTextContent(/^Nameservers: ns1\.…/);
    // A long target is cut in the middle, the full value in its title.
    expect(within(table).getByText('e4cc…vercel-dns-017.com')).toHaveAttribute('title', 'e4cc5786ce828de3.vercel-dns-017.com');
    // No "Not pointed" or "Owner banned" filler: the status chip and the owner's Banned badge say it.
    expect(within(table).queryByText('Not pointed')).toBeNull();
    expect(within(table).queryByText('Owner banned')).toBeNull();
    // The pod name itself opens the pod (no separate View column).
    const open = within(table).getAllByRole('link').find((l) => l.getAttribute('href') === '/admin/pods/alice');
    expect(open).toHaveTextContent(/^alice\.podu\.dev$/);
    expect(screen.getByRole('link', { name: 'Next page' })).toHaveAttribute('href', '/admin/pods?q=al&state=reserved&page=2');
    expect(screen.getByText('1–25 of 30')).toBeInTheDocument();
  });

  it('the Sort select (order=) and column headers set sort and dir; ?q=<pod> from a report lands filtered', async () => {
    admin();
    render(await PodsPage(sp({ order: 'name-asc', q: 'alice' })));
    expect(vi.mocked(listPodsPage).mock.calls.at(-1)![1]).toEqual({ q: 'alice', state: 'all', sort: 'name', dir: 'asc', page: 1 });
    expect(screen.getByRole('columnheader', { name: /Pod/ })).toHaveAttribute('aria-sort', 'ascending');
    expect(screen.getByRole('link', { name: /Claimed/ })).toHaveAttribute('href', '/admin/pods?q=alice');
    expect(screen.getByRole('link', { name: /^Pod/ })).toHaveAttribute('href', '/admin/pods?q=alice&sort=name&dir=desc');
  });

  it('after a release: a status note naming the pod (a bad name is ignored)', async () => {
    admin();
    render(await PodsPage(sp({ released: 'alice' })));
    expect(screen.getByRole('status')).toHaveTextContent('alice.podu.dev was released.');
    vi.mocked(listPodsPage).mockResolvedValueOnce({ ...podPage(), rows: [], total: 0 });
    render(await PodsPage(sp({ released: '<x>' })));
    expect(screen.queryByText(/<x>/)).toBeNull();
    expect(screen.getByRole('heading', { name: 'No pods yet' })).toBeInTheDocument();
  });
});

describe('AI page check in Admin', () => {
  it('Pods list: a flagged pod shows an "AI flagged" badge; others do not', async () => {
    admin();
    const page = podPage();
    vi.mocked(listPodsPage).mockResolvedValueOnce({ ...page, rows: page.rows.map((r) => (r.name === 'alice' ? { ...r, aiFlagged: true } : r)) });
    render(await PodsPage(sp()));
    expect(screen.getAllByText('AI flagged')).toHaveLength(1);
  });

  it('Pod page: "Not checked" without a result; verdict, brand and reason with one', async () => {
    admin();
    render(await PodPage(pod()));
    // Unflagged, the check sits under More details.
    expect(screen.getByText('AI page check')).toBeInTheDocument();
    expect(screen.getByText('Not checked')).toBeInTheDocument();
    expect(screen.getByText('AI page check').closest('details')).not.toBeNull();
    const aiCheck = { at: NOW_ISO, verdict: 'phishing' as const, brand: 'Example Bank', reason: 'A bank sign-in form posting to another host.', url: 'https://alice.podu.dev/' };
    vi.mocked(getAdminPodDetail).mockResolvedValueOnce(detail({ pod: { ...detail().pod, aiCheck } }));
    render(await PodPage(pod()));
    expect(screen.getByText('Phishing')).toBeInTheDocument();
    expect(screen.getByText('Brand: Example Bank')).toBeInTheDocument();
    expect(screen.getByText('A bank sign-in form posting to another host.')).toBeInTheDocument();
    // Flagged, it is a callout above the facts, not hidden.
    expect(screen.getByText('The AI page check flagged this pod.')).toBeInTheDocument();    expect(screen.queryByText('Still flagged')).not.toBeInTheDocument();
  });

  it('Pod page: an unreadable result after a flag says "Still flagged"; a plain unreadable does not', async () => {
    admin();
    const base = { at: NOW_ISO, reason: 'The page did not answer.', url: 'https://alice.podu.dev/' };
    vi.mocked(getAdminPodDetail).mockResolvedValueOnce(detail({ pod: { ...detail().pod, aiCheck: { ...base, verdict: 'unreadable', flaggedAt: NOW_ISO } } }));
    const { unmount } = render(await PodPage(pod()));
    expect(screen.getByText('Could not read')).toBeInTheDocument();
    expect(screen.getByText('Still flagged')).toBeInTheDocument();
    unmount();
    vi.mocked(getAdminPodDetail).mockResolvedValueOnce(detail({ pod: { ...detail().pod, aiCheck: { ...base, verdict: 'unreadable' } } }));
    render(await PodPage(pod()));
    expect(screen.queryByText('Still flagged')).not.toBeInTheDocument();
  });
});

describe('Pod page', () => {
  it('the full record: facts, records with sync state, shared values, journal, reports, requests, history as escaped text', async () => {
    admin();
    const { container } = render(await PodPage(pod()));
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('alice.podu.dev');
    expect(screen.getByRole('link', { name: '@octo' })).toHaveAttribute('href', '/admin/users?q=octo');
    expect(within(screen.getByRole('region', { name: 'Records table' })).getByText('Live in DNS')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Shared verification values table' })).toHaveTextContent('vc-domain-verify=alice.podu.dev,1a2b');
    expect(screen.getByRole('region', { name: 'DNS journal table' })).toHaveTextContent('cname.vercel-dns.com');
    expect(screen.getByRole('link', { name: 'Report 7' })).toHaveAttribute('href', '/admin/reports/7');
    expect(screen.getByText('Zoho: mx.zoho.eu')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'History table' })).toHaveTextContent('Taken down. Reason: <b>bad</b>');
    expect(container.querySelector('b b, td b')).toBeNull();
    expect(screen.getByRole('link', { name: 'Full audit log' })).toHaveAttribute('href', '/admin/audit?pod=alice');
    expect(screen.getByRole('button', { name: 'Re-sync alice.podu.dev' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Restore' })).toBeNull();
  });

  it('take down: Confirm stays off until a reason of 3+ characters; posts the note; refreshes', async () => {
    admin();
    render(await PodPage(pod()));
    fireEvent.click(screen.getByRole('button', { name: 'Take down' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Take down alice.podu.dev?' });
    const confirm = within(dialog).getByRole('button', { name: 'Take down alice' });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('Reason (sent to the owner)'), { target: { value: 'ab' } });
    expect(confirm).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('Reason (sent to the owner)'), { target: { value: '  Phishing page  ' } });
    fireEvent.click(confirm);
    await waitFor(() => expect(h.refresh).toHaveBeenCalled());
    expect(lastCall()).toEqual({ url: '/api/admin/pods/alice/takedown', body: { note: 'Phishing page' } });
  });

  it('taken down: restore needs a reason; release needs a reason and the typed name, then goes back to the list', async () => {
    admin();
    vi.mocked(getAdminPodDetail).mockResolvedValue(detail({ pod: { ...detail().pod, status: 'suspended', state: { key: 'suspended', label: 'Taken down', tone: 'danger' } }, actions: { resync: false, takedown: false, restore: true, release: true } }));
    try {
      render(await PodPage(pod()));
      expect(screen.getByText('Taken down.')).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Restore' }));
      const r = screen.getByRole('dialog', { name: 'Restore alice.podu.dev?' });
      fireEvent.change(within(r).getByLabelText('Reason (kept in the audit log)'), { target: { value: 'Appeal accepted' } });
      fireEvent.click(within(r).getByRole('button', { name: 'Restore alice' }));
      await waitFor(() => expect(lastCall()).toEqual({ url: '/api/admin/pods/alice/restore', body: { note: 'Appeal accepted' } }));

      fireEvent.click(screen.getByRole('button', { name: 'Release' }));
      const d = screen.getByRole('alertdialog', { name: 'Release alice.podu.dev?' });
      const go = within(d).getByRole('button', { name: 'Release alice' });
      fireEvent.change(within(d).getByLabelText('Reason (kept in the audit log)'), { target: { value: 'Owner asked' } });
      expect(go).toBeDisabled();
      fireEvent.change(within(d).getByLabelText('Type alice to confirm'), { target: { value: 'alice' } });
      fireEvent.click(go);
      await waitFor(() => expect(h.push).toHaveBeenCalledWith('/admin/pods?released=alice'));
      expect(lastCall()).toEqual({ url: '/api/admin/pods/alice/release', body: { note: 'Owner asked' } });
    } finally {
      vi.mocked(getAdminPodDetail).mockImplementation(async (_d, name) => (name === 'alice' ? detail() : null));
    }
  });

  it('an API refusal shows in the dialog; nothing refreshes', async () => {
    admin();
    fetchMock.mockResolvedValueOnce(json({ error: 'This pod is already taken down.' }, 409));
    render(await PodPage(pod()));
    fireEvent.click(screen.getByRole('button', { name: 'Take down' }));
    const dialog = screen.getByRole('alertdialog');
    fireEvent.change(within(dialog).getByLabelText('Reason (sent to the owner)'), { target: { value: 'Phishing' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Take down alice' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('This pod is already taken down.');
    expect(h.refresh).not.toHaveBeenCalled();
  });
});

describe('Users', () => {
  it('rows: login, account age, pods against the limit (just "2 of 10"), personal limit in its title, status; never an email', async () => {
    admin();
    const { container } = render(await UsersPage(sp({ filter: 'banned' })));
    expect(screen.getByRole('combobox', { name: 'Show' })).toHaveValue('banned');
    // No bar and no extra lines: the count alone.
    expect(screen.queryByRole('meter')).toBeNull();
    expect(screen.queryByText('Personal limit')).toBeNull();
    // Short: the oldest account's provider and its age (octo's oldest is the GitLab one, linked second).
    expect(screen.getByText(/^GitLab · \d+ years$/)).toBeInTheDocument();
    expect(screen.queryByText(/since/)).toBeNull();
    expect(screen.getByText('Spam pages')).toBeInTheDocument();
    // The count links to the pods; WCAG 2.5.3 label in name: the accessible name starts with the visible "2 of 10".
    const seePods = screen.getByRole('link', { name: '2 of 10 pods: see the pods of @octo' });
    expect(seePods).toHaveAttribute('href', '/admin/pods?q=%40octo');
    expect(seePods).toHaveAttribute('title', 'Personal limit: club');
    expect(seePods).not.toHaveAttribute('aria-label');
    expect(seePods.textContent?.startsWith('2 of 10')).toBe(true);
    expect(screen.queryByText('See pods')).toBeNull();
    expect(container.textContent).not.toMatch(/@example\.com/);
    // Delete only for an account with no pods that isn't banned; Lift ban for the banned one, which says why there is no Delete.
    expect(screen.queryByRole('button', { name: 'Delete @octo' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete @quiet' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete @spammer' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Lift ban on @spammer' })).toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Actions for @spammer' }).parentElement).toHaveTextContent('To delete, lift the ban first, with a reason.');
    expect(screen.getByRole('group', { name: 'Actions for @quiet' }).parentElement).not.toHaveTextContent('lift the ban first');
  });

  it('sign-ins: linked providers side by side when they add something; one sign-in with the same name is not repeated', async () => {
    admin();
    render(await UsersPage(sp()));
    const octo = within(screen.getByRole('list', { name: 'Sign-ins of @octo' })).getAllByRole('listitem');
    expect(octo.map((li) => li.textContent)).toEqual(['GitHub @octo', 'GitLab @octo-on-gitlab-with-a-very-long-name']);
    // Long logins are cut on screen; the tooltip keeps the whole name.
    const long = within(octo[1]).getByTitle('GitLab @octo-on-gitlab-with-a-very-long-name');
    expect(long.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    expect(long.querySelector('svg')).toHaveAttribute('data-provider', 'gitlab');
    expect(within(octo[0]).getByTitle('GitHub @octo').querySelector('svg')).toHaveAttribute('data-provider', 'github');
    // quiet has one GitLab sign-in named quiet: the row shows @quiet once.
    expect(screen.queryByRole('list', { name: 'Sign-ins of @quiet' })).toBeNull();
    // The account age names the oldest account's provider; with none known (quiet), just "Account".
    expect(screen.getByText(/^Account · \d+ years$/)).toBeInTheDocument();
    // No icon font, no image request.
    expect(document.querySelector('img, link[rel="stylesheet"], i[class]')).toBeNull();
  });

  it('row actions are 44 px icon buttons named in full, with a short tooltip; the table scrolls in its own labelled region', async () => {
    admin();
    const { container } = render(await UsersPage(sp()));
    const group = screen.getByRole('group', { name: 'Actions for @octo' });
    const buttons = within(group).getAllByRole('button');
    expect(buttons.map((b) => [b.getAttribute('aria-label'), b.getAttribute('data-tooltip')])).toEqual([
      ['Change limit for @octo', 'Change limit'],
      ['Ban @octo', 'Ban'],
    ]);
    for (const b of buttons) {
      expect(b).toHaveAttribute('type', 'button');
      expect(b.textContent).toBe('');
      expect(b.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
    }
    expect(within(screen.getByRole('group', { name: 'Actions for @quiet' })).getByRole('button', { name: 'Delete @quiet' })).toHaveAttribute('data-tooltip', 'Delete');
    expect(within(screen.getByRole('group', { name: 'Actions for @spammer' })).getByRole('button', { name: 'Lift ban on @spammer' })).toHaveAttribute('data-tooltip', 'Lift ban');
    const region = screen.getByRole('region', { name: 'Users table' });
    expect(region).toHaveAttribute('tabindex', '0');
    expect(region).toContainElement(container.querySelector('table'));
    const css = readFileSync('src/components/ui/icon-button.module.css', 'utf8');
    expect(css).toMatch(/\.btn \{[^}]*width: 44px; height: 44px;/);
    expect(css).toMatch(/\.btn:focus-visible \{ outline: 2px solid var\(--bridge\)/);
    expect(css).toMatch(/\.btn:hover::after, \.btn:focus-visible::after \{ opacity: 1; visibility: visible; \}/);
    expect(readFileSync('src/components/ui/table-box.module.css', 'utf8')).toMatch(/\.scroll \{[^}]*overflow-x: auto;/);
  });

  it('the admin badge is read-only: no control anywhere makes or removes an admin', async () => {
    admin();
    const { container } = render(await UsersPage(sp()));
    expect(within(container.querySelector('tbody')!.rows[2] as HTMLElement).getByText('Admin · GitHub')).toBeInTheDocument();
    const controls = [...container.querySelectorAll('button, a, input, select, form')];
    for (const c of controls) {
      const name = `${c.getAttribute('aria-label') ?? ''} ${c.textContent ?? ''} ${c.getAttribute('href') ?? ''} ${c.getAttribute('action') ?? ''} ${c.getAttribute('data-tooltip') ?? ''}`;
      expect(name, name).not.toMatch(/admin(?!\/(users|pods))/i);
    }
  });

  it('ban: reason and the typed login are both required; posts the note', async () => {
    admin();
    render(await UsersPage(sp()));
    fireEvent.click(screen.getByRole('button', { name: 'Ban @octo' }));
    const d = screen.getByRole('alertdialog', { name: 'Ban @octo?' });
    expect(d).toHaveTextContent('Takes down all 2 of their pods');
    const go = within(d).getByRole('button', { name: 'Ban @octo' });
    fireEvent.change(within(d).getByLabelText('Reason (sent to the user)'), { target: { value: 'Phishing pages' } });
    expect(go).toBeDisabled();
    fireEvent.change(within(d).getByLabelText('Type octo to confirm the ban'), { target: { value: 'octo' } });
    fireEvent.click(go);
    await waitFor(() => expect(h.refresh).toHaveBeenCalled());
    expect(lastCall()).toEqual({ url: '/api/admin/users/9/ban', body: { note: 'Phishing pages' } });
  });

  it('unban and delete post their reason to their routes', async () => {
    admin();
    render(await UsersPage(sp()));
    fireEvent.click(screen.getByRole('button', { name: 'Lift ban on @spammer' }));
    const u = screen.getByRole('dialog', { name: 'Lift the ban on @spammer?' });
    fireEvent.change(within(u).getByLabelText('Reason (kept in the audit log)'), { target: { value: 'Appeal ok' } });
    fireEvent.click(within(u).getByRole('button', { name: 'Lift ban' }));
    await waitFor(() => expect(lastCall()).toEqual({ url: '/api/admin/users/11/unban', body: { note: 'Appeal ok' } }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete @quiet' }));
    const d = screen.getByRole('alertdialog', { name: 'Delete @quiet?' });
    fireEvent.change(within(d).getByLabelText('Reason (kept in the audit log)'), { target: { value: 'privacy@ request' } });
    fireEvent.change(within(d).getByLabelText('Type quiet to confirm'), { target: { value: 'quiet' } });
    fireEvent.click(within(d).getByRole('button', { name: 'Delete @quiet' }));
    await waitFor(() => expect(lastCall()).toEqual({ url: '/api/admin/users/12/delete', body: { note: 'privacy@ request' } }));
  });

  it('change limit: the panel opens with the current limit, checks 0–100 and the reason, posts, closes', async () => {
    admin();
    render(await UsersPage(sp()));
    const open = screen.getByRole('button', { name: 'Change limit for @octo' });
    fireEvent.click(open);
    expect(open).toHaveAttribute('aria-expanded', 'true');
    const panel = screen.getByRole('form', { name: 'Change pod limit for @octo' });
    const limit = within(panel).getByLabelText('New limit');
    expect(limit).toHaveValue('10');
    expect(limit).toHaveFocus();
    fireEvent.change(limit, { target: { value: '101' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Save limit' }));
    expect(within(panel).getByRole('alert')).toHaveTextContent('from 0 to 100');
    fireEvent.change(limit, { target: { value: '' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Save limit' }));
    expect(within(panel).getByRole('alert')).toHaveTextContent('Give a reason');
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.change(within(panel).getByLabelText('Reason'), { target: { value: 'Back to normal' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Save limit' }));
    await waitFor(() => expect(screen.queryByRole('form', { name: /Change pod limit/ })).toBeNull());
    expect(lastCall()).toEqual({ url: '/api/admin/users/9/limit', body: { limit: null, reason: 'Back to normal' } });
    expect(screen.getByText('Pod limit for @octo saved.')).toBeInTheDocument();
  });

  it('change limit: the empty-box hint names the default that applies now (2 in early access, 5 after launch)', async () => {
    admin();
    vi.stubEnv('PRELAUNCH', '1');
    render(await UsersPage(sp()));
    fireEvent.click(screen.getByRole('button', { name: 'Change limit for @octo' }));
    expect(screen.getByRole('form', { name: 'Change pod limit for @octo' })).toHaveTextContent('Leave it empty for the default of 2.');
  });
});

describe('Reserved names', () => {
  it('your entries, the check result in plain words, and the built-in list', async () => {
    admin();
    render(await ReservedPage(sp({ check: 'paypal-login' })));
    const mine = screen.getByRole('region', { name: 'Your entries table' });
    expect(mine).toHaveTextContent('bank');
    expect(mine).toHaveTextContent('Phishing magnet');
    expect(mine).toHaveTextContent('Brand');
    // An add row without a category blocks as platform, and says so; an allow row has no category.
    const cells = (name: string) => {
      const tr = within(mine).getAllByRole('row').find((r) => r.querySelector('td')?.textContent === name)!;
      return within(tr).getAllByRole('cell').map((c) => c.textContent);
    };
    expect(cells('oldrow').slice(2, 4)).toEqual(['PlatformExact name', 'Kept for a partner']);
    expect(cells('github').slice(2, 4)).toEqual(['–', 'Owner approved']);
    expect(screen.getByRole('searchbox', { name: 'Name to check' })).toHaveValue('paypal-login');
    expect(screen.getByText(/looks like a reserved brand/)).toBeInTheDocument();
    expect(screen.getByText('Blocked')).toBeInTheDocument();
    const builtin = screen.getByRole('region', { name: 'Built-in list table' });
    expect(builtin).toHaveTextContent('Technical');
    expect(builtin).toHaveTextContent('dash');
  });

  it('add: reserve with a category posts name, category, match and reason; allow sends no category', async () => {
    admin();
    render(await ReservedPage(sp()));
    const form = screen.getByRole('form', { name: 'Add a name' });
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'Bank-Login' } });
    fireEvent.change(within(form).getByLabelText('Reason'), { target: { value: 'Phishing magnet' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Reserve name' }));
    await waitFor(() => expect(h.refresh).toHaveBeenCalled());
    expect(lastCall()).toEqual({ url: '/api/admin/reserved', body: { name: 'bank-login', action: 'add', category: 'brand', match: 'token', reason: 'Phishing magnet' } });
    fireEvent.change(within(form).getByLabelText('Action'), { target: { value: 'allow' } });
    expect(within(form).queryByLabelText('Category')).toBeNull();
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'github' } });
    fireEvent.change(within(form).getByLabelText('Reason'), { target: { value: 'Owner approved' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Allow name' }));
    await waitFor(() => expect(lastCall().body).toEqual({ name: 'github', action: 'allow', match: 'exact', reason: 'Owner approved' }));
  });

  it('add: a bad name or short reason is caught before any request', async () => {
    admin();
    render(await ReservedPage(sp()));
    const form = screen.getByRole('form', { name: 'Add a name' });
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: '-x' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Reserve name' }));
    expect(within(form).getByRole('alert')).toHaveTextContent('Use 2–63');
    fireEvent.change(within(form).getByLabelText('Name'), { target: { value: 'okname' } });
    fireEvent.click(within(form).getByRole('button', { name: 'Reserve name' }));
    expect(within(form).getByRole('alert')).toHaveTextContent('Give a reason');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('remove asks for a reason first, then posts it', async () => {
    admin();
    render(await ReservedPage(sp()));
    fireEvent.click(screen.getByRole('button', { name: 'Remove bank' }));
    const d = screen.getByRole('alertdialog', { name: 'Remove the override for bank?' });
    const go = within(d).getByRole('button', { name: 'Remove bank' });
    expect(go).toBeDisabled();
    fireEvent.change(within(d).getByLabelText('Reason (kept in the audit log)'), { target: { value: 'ab' } });
    expect(go).toBeDisabled();
    fireEvent.change(within(d).getByLabelText('Reason (kept in the audit log)'), { target: { value: 'Partner gave it up' } });
    await act(async () => fireEvent.click(go));
    expect(lastCall()).toEqual({ url: '/api/admin/reserved/bank/remove', body: { note: 'Partner gave it up' } });
  });
});

describe('Audit log', () => {
  it('filters keep their values; rows in plain words, escaped, no JSON; pager keeps the filters', async () => {
    admin();
    const { container } = render(await AuditPage(sp({ pod: 'alice', actor: 'boss', group: 'moderation', from: '2027-02-01', to: '2027-02-28' })));
    expect(screen.getByRole('searchbox', { name: 'Pod name' })).toHaveValue('alice');
    expect(screen.getByRole('searchbox', { name: 'Who: @username or system' })).toHaveValue('@boss');
    expect(screen.getByRole('combobox', { name: 'Kind' })).toHaveValue('moderation');
    expect(screen.getByLabelText('From')).toHaveValue('2027-02-01');
    const table = screen.getByRole('region', { name: 'Audit log table' });
    expect(table).toHaveTextContent('Banned @spammer and took down 0 pods. Reason: Spam pages');
    expect(table).toHaveTextContent('Taken down. Reason: <script>x</script>');
    expect(table.textContent).not.toMatch(/token|\{"/);
    expect(container.querySelector('script')).toBeNull();
    expect(screen.getByRole('link', { name: 'Next page' })).toHaveAttribute('href', '/admin/audit?actor=%40boss&group=moderation&pod=alice&from=2027-02-01&to=2027-02-28&page=2');
  });
});
