import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setFakeAdmins } from '../helpers/session';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { MyPod } from '@/lib/pods/queries';

const redirect = vi.fn((url: string) => {
  throw new Error(`NEXT_REDIRECT ${url}`);
});
vi.mock('@/lib/admin/guard', async (orig) => ({ ...(await orig<typeof import('@/lib/admin/guard')>()), isAdminUser: (await import('../helpers/session')).fakeIsAdminUser }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }), redirect: (url: string) => redirect(url), notFound: vi.fn() }));
const sessionUser = vi.fn();
vi.mock('@/lib/api/http', () => ({ sessionUser: async () => (await import('../helpers/session')).asSignedIn(await sessionUser()) }));
vi.mock('@/lib/deps', () => ({ getDeps: () => ({ fake: true, now: () => NOW }) }));
const listMyPods = vi.fn();
vi.mock('@/lib/pods/queries', () => ({ listMyPods: (...a: unknown[]) => listMyPods(...a) }));
const podLimitInfo = vi.fn();
vi.mock('@/lib/pods/service', async (orig) => ({ ...(await orig<typeof import('@/lib/pods/service')>()), podLimitInfo: (...a: unknown[]) => podLimitInfo(...a) }));
const userChromeCounts = vi.fn();
vi.mock('@/lib/dash/counts', () => ({ userChromeCounts: (...a: unknown[]) => userChromeCounts(...a), countsOrNull: async (_w: string, f: () => unknown) => f() }));

const NOW = new Date('2026-11-23T12:00:00.000Z');
const DAY = 86_400_000;
const { default: PodsPage, metadata } = await import('@/app/(dash)/pods/(list)/page');

const USER = { id: 42, login: 'alice' };
const LONG = 'a'.repeat(30) + '-' + 'b'.repeat(32); // 63 characters

const pod = (over: Partial<MyPod> = {}): MyPod => ({
  name: 'alice',
  host: 'vercel',
  status: 'active',
  state: { key: 'live', label: 'Live', tone: 'ok' },
  records: { '@': { CNAME: 'alice-portfolio.vercel.app' } },
  txt: [],
  reservedUntil: null,
  createdAt: '2026-11-12T09:00:00.000Z',
  brokenSince: null,
  dnsError: null,
  sharedTxt: [],
  lastCheck: { at: new Date(NOW.getTime() - 4 * 60_000).toISOString(), reaches: true },
  ...over,
});
const reserved = (name: string, daysLeft: number, created = '2026-11-20T09:00:00.000Z'): MyPod =>
  pod({
    name,
    host: null,
    status: 'reserved',
    records: {},
    lastCheck: null,
    createdAt: created,
    reservedUntil: new Date(NOW.getTime() + daysLeft * DAY).toISOString(),
    state: { key: 'reserved', label: 'Reserved · not pointed yet', tone: 'muted', daysLeft },
  });
const attention = (name: string) => pod({ name, status: 'pending', state: { key: 'needs-attention', label: 'Needs attention', tone: 'warn' }, createdAt: '2026-11-01T09:00:00.000Z' });

async function renderPage(params: Record<string, string> = {}) {
  return render(await PodsPage({ searchParams: Promise.resolve(params) }));
}
const rows = () => screen.queryAllByRole('article').map((a) => a.getAttribute('aria-label'));

beforeEach(() => {
  sessionUser.mockResolvedValue(USER);
  listMyPods.mockResolvedValue([]);
  podLimitInfo.mockResolvedValue({ limit: 5, personal: false });
  userChromeCounts.mockResolvedValue({ pods: 0, openRequests: 0 });
  window.history.replaceState(null, '', '/pods');
  delete process.env.PRELAUNCH;
  setFakeAdmins();
});
afterEach(() => {
  delete process.env.PRELAUNCH;
  setFakeAdmins();
});

describe('My Pods: access and metadata', () => {
  it('signed out → sign-in, coming back with the list query', async () => {
    sessionUser.mockResolvedValue(null);
    await expect(PodsPage({ searchParams: Promise.resolve({ status: 'live' }) })).rejects.toThrow('NEXT_REDIRECT /signin?callbackUrl=%2Fpods%3Fstatus%3Dlive');
  });
  it('is not indexed', () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });
});

describe('My Pods: empty state', () => {
  it('no pods: the empty state (States "My Pods, empty") links to Claim a pod; no used line (the sidebar meter has it)', async () => {
    await renderPage();
    expect(screen.getByRole('heading', { level: 1, name: 'My Pods' })).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/pods used/);
    expect(screen.queryByRole('meter')).toBeNull();
    expect(screen.getByRole('heading', { level: 2, name: 'No pods yet' })).toBeInTheDocument();
    const claims = screen.getAllByRole('link', { name: /Claim a pod/ });
    expect(claims).toHaveLength(1); // the empty state only: no second claim button in the heading
    expect(claims[0]).toHaveAttribute('href', '/claim');
    expect(screen.queryByRole('searchbox')).toBeNull();
  });

  it('early access, a non-admin: Claim is a link and the early-access note shows under the meter', async () => {
    process.env.PRELAUNCH = '1';
    podLimitInfo.mockResolvedValue({ limit: 2, personal: false });
    await renderPage();
    expect(screen.getAllByRole('link', { name: /Claim a pod/ })[0]).toHaveAttribute('href', '/claim');
    expect(screen.getByText('Early access: up to 2 pods each until 9 February 2027, then 15.')).toBeInTheDocument();
  });

  it('after launch there is no early-access note', async () => {
    process.env.PRELAUNCH = '';
    await renderPage();
    expect(screen.queryByText(/^Early access:/)).toBeNull();
  });

  it('early access, at the limit of 2: the limit message and no claim button', async () => {
    process.env.PRELAUNCH = '1';
    listMyPods.mockResolvedValue([pod(), pod()]);
    podLimitInfo.mockResolvedValue({ limit: 2, personal: false });
    await renderPage();
    expect(screen.getAllByText("You've used all 2 pods. Delete one to claim another.").length).toBeGreaterThan(0);
    expect(screen.queryByRole('link', { name: /Claim a pod/ })).toBeNull();
  });

  it('a signed-in user with room left gets the Claim link', async () => {
    process.env.PRELAUNCH = '1';
    await renderPage();
    expect(screen.getAllByRole('link', { name: /Claim a pod/ })[0]).toHaveAttribute('href', '/claim');
    expect(screen.queryByRole('button', { name: /Claim/ })).toBeNull();
  });

  it('an account with limit 0 gets the limit message instead of a claim button', async () => {
    podLimitInfo.mockResolvedValue({ limit: 0, personal: true });
    await renderPage();
    expect(screen.queryByRole('link', { name: /Claim/ })).toBeNull();
    expect(screen.getAllByText("Your account can't claim pods right now. Contact support@podu.dev.").length).toBeGreaterThan(0);
  });
});

describe('My Pods: limits', () => {
  it('shows used / limit and a personal limit note', async () => {
    listMyPods.mockResolvedValue([pod()]);
    podLimitInfo.mockResolvedValue({ limit: 8, personal: true });
    await renderPage();
    expect(document.body).toHaveTextContent('1 of 8 pods used · always free');
    expect(screen.getByText('Your account has a personal limit of 8 pods.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Claim a pod' })).toHaveAttribute('href', '/claim');
  });
  it('no personal note on the default limit; at the limit, no claim link but the reason', async () => {
    listMyPods.mockResolvedValue(['a1', 'a2', 'a3', 'a4', 'a5'].map((name) => pod({ name })));
    await renderPage();
    // At the limit the used line gives way to the reason.
    expect(document.body).not.toHaveTextContent(/pods used/);
    expect(screen.queryByText(/personal limit/)).toBeNull();
    expect(screen.queryByRole('link', { name: 'Claim a pod' })).toBeNull();
    expect(screen.getByText("You've used all 5 pods. Delete one to claim another.")).toBeInTheDocument();
  });
  it('a limit of 1 reads "1 pod"', async () => {
    podLimitInfo.mockResolvedValue({ limit: 1, personal: true });
    await renderPage();
    expect(screen.getByText('Your account has a personal limit of 1 pod.')).toBeInTheDocument();
  });
});

describe('My Pods: the meter and the toolbar', () => {
  it('the status strip counts each group and toggles its filter', async () => {
    listMyPods.mockResolvedValue([pod({ name: 'a1' }), pod({ name: 'a2' }), reserved('r1', 3), attention('att')]);
    await renderPage();
    const strip = screen.getByRole('list', { name: 'Pods by status' });
    const live = within(strip).getByRole('button', { name: /^Live/ });
    expect(live).toHaveTextContent('2');
    expect(live).toHaveAttribute('aria-pressed', 'false');
    expect(within(strip).getByRole('button', { name: /^Needs you/ })).toHaveTextContent('1');
    expect(within(strip).getByRole('button', { name: /^Reserved/ })).toHaveTextContent('1');
    fireEvent.click(live);
    expect(live).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByRole('article', { name: 'r1.podu.dev' })).toBeNull();
    expect(screen.getByRole('article', { name: 'a1.podu.dev' })).toBeInTheDocument();
    fireEvent.click(live);
    expect(screen.getByRole('article', { name: 'r1.podu.dev' })).toBeInTheDocument();
  });

  it('a personal limit of 8 with 3 pods: 3 of 8 used', async () => {
    listMyPods.mockResolvedValue(['a1', 'a2', 'a3'].map((name) => pod({ name })));
    podLimitInfo.mockResolvedValue({ limit: 8, personal: true });
    await renderPage();
    expect(document.body).toHaveTextContent('3 of 8 pods used');
  });

  it('search, status and sort sit in one labelled search landmark; each control has a name', async () => {
    listMyPods.mockResolvedValue([pod()]);
    await renderPage();
    const search = screen.getByRole('search', { name: 'Find pods' });
    expect(within(search).getByRole('searchbox', { name: 'Search pods' })).toBeInTheDocument();
    expect(within(search).getByRole('combobox', { name: 'Status' })).toBeInTheDocument();
    expect(within(search).getByRole('combobox', { name: 'Sort' })).toBeInTheDocument();
  });

  it('the column headings are drawn once and hidden; each cell names itself for screen readers', async () => {
    listMyPods.mockResolvedValue([pod()]);
    const { container } = await renderPage();
    const head = container.querySelector('[aria-hidden="true"] > span');
    expect(head?.textContent).toBe('Pod');
    const row = screen.getByRole('article', { name: 'alice.podu.dev' });
    expect(within(row).getByText('Host:', { exact: false })).toBeInTheDocument();
    expect(within(row).getByText('Last check:', { exact: false })).toBeInTheDocument();
  });

  it('no match uses the empty pattern: a heading, the reason and a Clear filters button', async () => {
    listMyPods.mockResolvedValue([pod()]);
    await renderPage({ q: 'zzz' });
    expect(screen.getByRole('heading', { level: 2, name: 'No matches' })).toBeInTheDocument();
    expect(screen.getByText('No pods match your search and filter.')).toBeInTheDocument();
  });
});

describe('My Pods: rows (health summary)', () => {
  it('a live pod: address links to its page, where it points, host, state, last check', async () => {
    listMyPods.mockResolvedValue([pod({ records: { '@': { CNAME: 'alice-portfolio.vercel.app' }, _discord: { TXT: ['dh=1'] } } })]);
    await renderPage();
    const row = screen.getByRole('article', { name: 'alice.podu.dev' });
    const links = within(row).getAllByRole('link');
    expect(links.every((l) => l.getAttribute('href') === '/pods/alice')).toBe(true);
    expect(within(row).getByRole('heading', { level: 2 })).toHaveTextContent(/^alice\.podu\.dev$/);
    // Visible "Manage", the address for screen readers (the visible word starts the name).
    expect(within(row).getByRole('link', { name: 'Manage alice.podu.dev' })).toBeInTheDocument();
    expect(row).toHaveTextContent('alice.podu.devpoints to alice-portfolio.vercel.app');
    expect(row).toHaveTextContent('Host: Vercel');
    expect(within(row).getByText('Live')).toHaveAttribute('data-tone', 'ok');
    // The record count and the claim date are on the pod's page, not in the row.
    expect(row).not.toHaveTextContent('1 CNAME');
    expect(row).toHaveTextContent('Last check: 4 min ago, reachable');
  });

  it('a reserved pod: not pointed yet with the days left, the date, and Point it now', async () => {
    listMyPods.mockResolvedValue([reserved('alice-blog', 13)]);
    await renderPage();
    const row = screen.getByRole('article', { name: 'alice-blog.podu.dev' });
    expect(row).toHaveTextContent('Not pointed yet · 13 days left');
    expect(row).toHaveTextContent('Host: —None yet');
    // Reserved is an outline badge, short label; the deadline beside it.
    expect(within(row).getByText('Reserved')).toHaveAttribute('data-tone', 'outline');
    expect(row).toHaveTextContent('Last check: —Not checked yet');
    expect(row).toHaveTextContent('Point it by 6 Dec 2026 or the name is released.');
    expect(within(row).getByRole('link', { name: 'Point it alice-blog.podu.dev' })).toHaveAttribute('href', '/pods/alice-blog');
  });

  it('under a day left and the last day read naturally', async () => {
    listMyPods.mockResolvedValue([reserved('one', 1), reserved('zero', 0)]);
    await renderPage();
    expect(within(screen.getByRole('article', { name: 'one.podu.dev' })).getByText('less than a day left')).toBeInTheDocument();
    expect(within(screen.getByRole('article', { name: 'zero.podu.dev' })).getByText('last day')).toBeInTheDocument();
  });

  it('needs attention, not reaching, taken down and releasing each explain themselves', async () => {
    listMyPods.mockResolvedValue([
      attention('att'),
      pod({ name: 'nr', status: 'broken', state: { key: 'not-reaching', label: 'Not reaching site', tone: 'warn' } }),
      pod({ name: 'td', status: 'suspended', state: { key: 'suspended', label: 'Taken down', tone: 'danger' } }),
      pod({ name: 'rel', status: 'deleting', state: { key: 'deleting', label: 'Releasing…', tone: 'muted' } }),
    ]);
    await renderPage();
    expect(screen.getByRole('article', { name: 'att.podu.dev' })).toHaveTextContent("We couldn't apply its DNS records");
    expect(screen.getByRole('article', { name: 'nr.podu.dev' })).toHaveTextContent("Your host isn't answering");
    const td = screen.getByRole('article', { name: 'td.podu.dev' });
    expect(td).toHaveTextContent('Taken down');
    expect(within(td).getByRole('link', { name: 'abuse@podu.dev' })).toHaveAttribute('href', 'mailto:abuse@podu.dev');
    expect(within(td).getByRole('link', { name: 'View td.podu.dev' })).toHaveAttribute('href', '/pods/td');
    expect(within(td).queryByRole('link', { name: /Manage/ })).toBeNull();
    expect(screen.getByRole('article', { name: 'rel.podu.dev' })).toHaveTextContent('Releasing: removing its DNS records');
  });

  it('a pod never checked says so', async () => {
    listMyPods.mockResolvedValue([pod({ lastCheck: null })]);
    await renderPage();
    expect(screen.getByRole('article', { name: 'alice.podu.dev' })).toHaveTextContent('Not checked yet');
  });

  it('a 63-character name is rendered whole and can wrap anywhere', async () => {
    listMyPods.mockResolvedValue([pod({ name: LONG })]);
    await renderPage();
    const row = screen.getByRole('article', { name: `${LONG}.podu.dev` });
    expect(row).toHaveTextContent(LONG);
  });
});

describe('My Pods: search, filter, sort and the URL', () => {
  const many = () => [pod({ name: 'zeta', createdAt: '2026-11-22T09:00:00.000Z' }), reserved('blog', 9, '2026-11-15T09:00:00.000Z'), reserved('beta', 2, '2026-11-18T09:00:00.000Z'), attention('gamma')];

  it('default order is needs action first: needs attention, then the reserved pod with fewest days', async () => {
    listMyPods.mockResolvedValue(many());
    await renderPage();
    expect(rows()).toEqual(['gamma.podu.dev', 'beta.podu.dev', 'blog.podu.dev', 'zeta.podu.dev']);
    expect(screen.getByRole('combobox', { name: 'Sort' })).toHaveValue('action');
  });

  it('the first render follows the URL (?q=&status=&sort=)', async () => {
    listMyPods.mockResolvedValue(many());
    await renderPage({ status: 'reserved', sort: 'name' });
    expect(rows()).toEqual(['beta.podu.dev', 'blog.podu.dev']);
    expect(screen.getByRole('combobox', { name: 'Status' })).toHaveValue('reserved');
    expect(screen.getByRole('combobox', { name: 'Sort' })).toHaveValue('name');
    expect(screen.getByRole('status')).toHaveTextContent('Showing 2 of 4 pods');
  });

  it('searching filters by name, lower-cased, and writes ?q= into the URL without a reload', async () => {
    listMyPods.mockResolvedValue(many());
    await renderPage();
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search pods' }), { target: { value: 'BE' } });
    expect(rows()).toEqual(['beta.podu.dev']);
    expect(screen.getByRole('searchbox', { name: 'Search pods' })).toHaveValue('be');
    expect(window.location.search).toBe('?q=be');
  });

  it('status and sort change the list and the URL; status options carry counts', async () => {
    listMyPods.mockResolvedValue(many());
    await renderPage();
    const status = screen.getByRole('combobox', { name: 'Status' });
    expect(within(status).getByRole('option', { name: 'Reserved (2)' })).toBeInTheDocument();
    expect(within(status).getByRole('option', { name: 'All statuses (4)' })).toBeInTheDocument();
    fireEvent.change(status, { target: { value: 'reserved' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Sort' }), { target: { value: 'newest' } });
    expect(rows()).toEqual(['beta.podu.dev', 'blog.podu.dev']);
    expect(window.location.search).toBe('?status=reserved&sort=newest');
    fireEvent.change(screen.getByRole('combobox', { name: 'Sort' }), { target: { value: 'oldest' } });
    expect(rows()).toEqual(['blog.podu.dev', 'beta.podu.dev']);
  });

  it('no match: says so, and Clear filters brings every pod back and clears the URL', async () => {
    listMyPods.mockResolvedValue(many());
    await renderPage({ q: 'nothing', status: 'live' });
    expect(rows()).toEqual([]);
    expect(screen.getByText('No pods match your search and filter.')).toBeInTheDocument();
    act(() => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Clear filters' })[0]);
    });
    expect(rows()).toHaveLength(4);
    expect(window.location.search).toBe('');
    expect(screen.getByRole('searchbox', { name: 'Search pods' })).toHaveValue('');
  });

  it('unknown query values fall back to the defaults', async () => {
    listMyPods.mockResolvedValue(many());
    await renderPage({ status: '<script>', sort: 'x' });
    expect(rows()).toHaveLength(4);
    expect(screen.getByRole('combobox', { name: 'Status' })).toHaveValue('all');
  });
});

describe('My Pods: notes and no dead controls', () => {
  it('open requests: a line with the count and See requests (Account and Host guides live in the chrome)', async () => {
    listMyPods.mockResolvedValue([pod()]);
    userChromeCounts.mockResolvedValue({ pods: 1, openRequests: 2 });
    await renderPage();
    expect(screen.getByText('You have 2 open requests waiting for review.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'See requests' })).toHaveAttribute('href', '/requests');
  });

  it('one open request reads in the singular; none (or an unknown count) shows no callout', async () => {
    listMyPods.mockResolvedValue([pod()]);
    userChromeCounts.mockResolvedValue({ pods: 1, openRequests: 1 });
    const { unmount } = await renderPage();
    expect(screen.getByText('You have 1 open request waiting for review.')).toBeInTheDocument();
    unmount();
    userChromeCounts.mockResolvedValue({ pods: 1, openRequests: 0 });
    await renderPage();
    expect(screen.queryByRole('link', { name: 'See requests' })).toBeNull();
  });

  it('every button either does something or is disabled with a reason', async () => {
    process.env.PRELAUNCH = '1';
    listMyPods.mockResolvedValue([pod(), reserved('r', 3)]);
    await renderPage({ q: 'zzz' });
    for (const b of screen.getAllByRole('button')) {
      if (b.hasAttribute('disabled')) expect(b.getAttribute('aria-describedby')).toBeTruthy();
      else expect(b).toHaveAttribute('type');
    }
    // No links to the old public paths that now bounce to www.
    for (const a of screen.queryAllByRole('link')) expect(a.getAttribute('href')).not.toMatch(/^\/(terms|privacy|acceptable-use|lookup|guides)/);
  });
});
