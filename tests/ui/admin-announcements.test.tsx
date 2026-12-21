/**
 * Admin › Announcements: the list (status chips, the on/off switch, delete with a confirm, the empty state) and the
 * form (counters, one-line text, field errors from the server and the same rules in the browser, show once for popups
 * only, the live preview), plus access for the three pages.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setFakeAdmins } from '../helpers/session';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { AnnouncementRow } from '@/lib/announcements/store';
import { MESSAGES } from '@/lib/announcements/rules';

const h = vi.hoisted(() => ({
  session: null as null | { user: { id: number; login: string } },
  getDeps: vi.fn(() => ({ db: {} })),
  refresh: vi.fn(),
  push: vi.fn(),
  rows: [] as unknown[],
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
  usePathname: () => '/admin/announcements',
}));
vi.mock('@/lib/announcements/store', () => ({
  listAnnouncements: vi.fn(async () => h.rows),
  getAnnouncement: vi.fn(async (_d: unknown, id: number) => (h.rows as AnnouncementRow[]).find((r) => r.id === id) ?? null),
}));

import ListPage, { generateMetadata as listMeta } from '@/app/(dash)/admin/announcements/page';
import NewPage, { generateMetadata as newMeta } from '@/app/(dash)/admin/announcements/new/page';
import EditPage, { generateMetadata as editMeta } from '@/app/(dash)/admin/announcements/[id]/page';
import { AnnouncementForm } from '@/app/(dash)/admin/announcements/announcement-form';

const DAY = 86_400_000;
const at = (ms: number) => new Date(Date.now() + ms);
const row = (over: Partial<AnnouncementRow>): AnnouncementRow => ({
  id: 1,
  kind: 'bar',
  tone: 'info',
  title: 'Podu opens on 9 February 2027',
  body: 'Claims open on launch day.',
  linkText: null,
  linkUrl: null,
  where: 'both',
  audience: 'everyone',
  enabled: true,
  startsAt: null,
  endsAt: null,
  showOnce: false,
  createdAt: at(-DAY),
  updatedAt: at(-DAY),
  createdBy: 'boss',
  updatedBy: 'boss',
  ...over,
});
const ROWS = () => [
  row({ id: 1, title: 'Launch bar' }),
  row({ id: 2, title: 'Maintenance', kind: 'popup', tone: 'warning', where: 'dash', audience: 'signed_in', startsAt: new Date('2099-03-05T08:00:00Z'), showOnce: true }),
  row({ id: 3, title: 'Old news', where: 'www', endsAt: new Date('2020-01-01T10:30:00Z') }),
  row({ id: 4, title: 'Hidden one', enabled: false, audience: 'admins', where: 'dash' }),
];

const sp = () => ({ searchParams: Promise.resolve({}) });
const idp = (id = '2') => ({ params: Promise.resolve({ id }) });
const admin = () => {
  h.session = { user: { id: 1, login: 'boss' } };
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
let fetchMock: ReturnType<typeof vi.fn>;
const lastCall = () => {
  const [url, init] = fetchMock.mock.calls.at(-1) as [string, RequestInit];
  return { url, method: init.method, body: init.body ? JSON.parse(String(init.body)) : undefined };
};

beforeEach(() => {
  h.session = null;
  h.rows = ROWS();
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
  const PAGES: [string, string, () => Promise<React.ReactElement>][] = [
    ['list', '/admin/announcements', () => ListPage(sp())],
    ['new', '/admin/announcements/new', () => NewPage()],
    ['edit', '/admin/announcements/2', () => EditPage(idp())],
  ];
  it.each(PAGES)('%s: sign-in with its path when signed out, 404 for a non-admin; nothing else is read', async (_n, path, load) => {
    await expect(load()).rejects.toThrow(`NEXT_REDIRECT /signin?callbackUrl=${encodeURIComponent(path)}`);
    h.session = { user: { id: 2, login: 'someone' } };
    await expect(load()).rejects.toThrow('NEXT_NOT_FOUND');
    // Only the admins lookup for the signed-in account; nothing the page shows is read.
    expect(h.getDeps).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['list', () => listMeta(), 'Admin: Announcements'],
    ['new', () => newMeta(), 'Admin: New announcement'],
    ['edit', () => editMeta(), 'Admin: Edit announcement'],
  ] as const)('%s metadata: the 404 title unless the viewer is an admin', async (_n, meta, title) => {
    expect((await meta()).title).toBe('Page not found');
    admin();
    expect(await meta()).toMatchObject({ title, robots: { index: false, follow: false } });
  });

  it.each(PAGES)('%s: one h1 for an admin', async (_n, _p, load) => {
    admin();
    render(await load());
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
  });

  it('an unknown or malformed id is a 404', async () => {
    admin();
    await expect(EditPage(idp('99'))).rejects.toThrow('NEXT_NOT_FOUND');
    await expect(EditPage(idp('x1'))).rejects.toThrow('NEXT_NOT_FOUND');
  });
});

describe('the list', () => {
  const table = () => screen.getByRole('region', { name: 'Announcements table' });
  const rowOf = (title: string) => screen.getByRole('link', { name: title }).closest('tr')!;

  it('a row per message with kind, where and who in one line, and a status chip for each state; titles link to the edit page', async () => {
    admin();
    render(await ListPage(sp()));
    expect(screen.getByText('Only the newest bar and the newest popup show at a time.')).toBeInTheDocument();
    expect(within(table()).getAllByRole('row')).toHaveLength(5);
    expect(screen.getByRole('link', { name: 'Launch bar' })).toHaveAttribute('href', '/admin/announcements/1');
    const launch = within(rowOf('Launch bar'));
    expect(launch.getByText('Bar on the dashboard and website, for everyone')).toBeInTheDocument();
    expect(launch.getByText('Showing')).toBeInTheDocument();
    const maint = within(rowOf('Maintenance'));
    expect(maint.getByText('Popup on the dashboard, for signed-in users')).toBeInTheDocument();
    expect(maint.getByText('Scheduled')).toBeInTheDocument();
    expect(maint.getByText('From 5 Mar 2099, 08:00 UTC')).toBeInTheDocument();
    const old = within(rowOf('Old news'));
    expect(old.getByText(/on the website,/)).toBeInTheDocument();
    expect(old.getByText('Ended')).toBeInTheDocument();
    expect(old.getByText('Until 1 Jan 2020, 10:30 UTC')).toBeInTheDocument();
    const hidden = within(rowOf('Hidden one'));
    expect(hidden.getByText(/for admins only$/)).toBeInTheDocument();
    expect(hidden.getByText('Off', { selector: '[data-tone]' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'New announcement' })).toHaveAttribute('href', '/admin/announcements/new');
  });

  it('the list page and the edit page have no axe violations', async () => {
    const { default: axe } = await import('axe-core');
    admin();
    for (const load of [() => ListPage(sp()), () => EditPage(idp('2'))]) {
      const { container, unmount } = render(<main>{await load()}</main>);
      const r = await axe.run(container, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
      expect(r.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
      unmount();
    }
  });

  it('the switch posts the new state, then refreshes the page', async () => {
    admin();
    render(await ListPage(sp()));
    const sw = within(rowOf('Launch bar')).getByRole('switch', { name: 'Show Launch bar' });
    expect(sw).toHaveAttribute('aria-checked', 'true');
    await act(async () => fireEvent.click(sw));
    expect(lastCall()).toEqual({ url: '/api/admin/announcements/1/toggle', method: 'POST', body: { enabled: false } });
    expect(sw).toHaveAttribute('aria-checked', 'false');
    await waitFor(() => expect(h.refresh).toHaveBeenCalled());
  });

  it('the switch moves at once and goes back with the error shown when saving fails', async () => {
    admin();
    let answer: (r: Response) => void = () => {};
    fetchMock.mockImplementationOnce(() => new Promise<Response>((r) => (answer = r)));
    render(await ListPage(sp()));
    const sw = within(rowOf('Hidden one')).getByRole('switch', { name: 'Show Hidden one' });
    fireEvent.click(sw);
    expect(sw).toHaveAttribute('aria-checked', 'true');
    await act(async () => answer(json({ error: 'Too many changes. Wait a minute.' }, 429)));
    expect(sw).toHaveAttribute('aria-checked', 'false');
    expect(within(rowOf('Hidden one')).getByRole('alert')).toHaveTextContent('Too many changes. Wait a minute.');
    expect(h.refresh).not.toHaveBeenCalled();
  });

  it('delete asks first; Cancel sends nothing; confirming deletes and refreshes', async () => {
    admin();
    render(await ListPage(sp()));
    fireEvent.click(within(rowOf('Old news')).getByRole('button', { name: 'Delete Old news' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Delete this announcement?' });
    expect(dialog).toHaveTextContent('It disappears from every page at once.');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(within(rowOf('Old news')).getByRole('button', { name: 'Delete Old news' }));
    await act(async () => fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete announcement' })));
    expect(lastCall()).toEqual({ url: '/api/admin/announcements/3', method: 'DELETE', body: {} });
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(h.refresh).toHaveBeenCalled();
  });

  it('a failed delete keeps the dialog open with the error', async () => {
    admin();
    fetchMock.mockImplementationOnce(async () => json({ error: 'No such announcement.' }, 404));
    render(await ListPage(sp()));
    fireEvent.click(within(rowOf('Old news')).getByRole('button', { name: 'Delete Old news' }));
    await act(async () => fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete announcement' })));
    expect(within(screen.getByRole('alertdialog')).getByRole('alert')).toHaveTextContent('No such announcement.');
  });

  it('empty: the States pattern with one New announcement button', async () => {
    admin();
    h.rows = [];
    render(await ListPage(sp()));
    expect(screen.getByRole('heading', { name: 'No announcements yet.' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Announcements table' })).toBeNull();
    expect(screen.getAllByRole('link', { name: 'New announcement' }).length).toBeGreaterThan(0);
  });
});

describe('the form', () => {
  const box = (name: string | RegExp) => screen.getByRole('textbox', { name });
  const preview = () => screen.getByRole('region', { name: 'Preview' });

  it('counters for title and text; the text stays one line', () => {
    render(<AnnouncementForm />);
    expect(screen.getByText('0/80')).toBeInTheDocument();
    expect(screen.getByText('0/300')).toBeInTheDocument();
    fireEvent.change(box('Title'), { target: { value: 'Hello there' } });
    expect(screen.getByText('11/80')).toBeInTheDocument();
    fireEvent.change(box('Text'), { target: { value: 'One\nTwo\r\nThree' } });
    expect(box('Text')).toHaveValue('One Two Three');
    expect(screen.getByText('13/300')).toBeInTheDocument();
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    box('Text').dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
  });

  it('show once only for popups; the website note when Where includes the website', () => {
    render(<AnnouncementForm />);
    expect(screen.queryByRole('checkbox', { name: 'Show once per person' })).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Popup' }));
    expect(screen.getByRole('checkbox', { name: 'Show once per person' })).toBeChecked();
    expect(screen.getByText('After Close it stays closed in that browser. Editing the message shows it once more.')).toBeInTheDocument();
    expect(screen.queryByText('The website only shows messages for everyone.')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Both' }));
    expect(screen.getByText('The website only shows messages for everyone.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('radio', { name: 'Bar' }));
    expect(screen.queryByRole('checkbox', { name: 'Show once per person' })).toBeNull();
  });

  it('the preview follows the typing: the real bar, then the popup drawn in the page', () => {
    render(<AnnouncementForm />);
    fireEvent.change(box('Title'), { target: { value: 'Sunday pause' } });
    fireEvent.change(box('Text'), { target: { value: 'Ten minutes.' } });
    expect(within(preview()).getByText('Sunday pause')).toBeInTheDocument();
    expect(within(preview()).getByText('Ten minutes.', { exact: false })).toBeInTheDocument();
    expect(within(preview()).queryByRole('complementary')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Popup' }));
    fireEvent.change(box('Title'), { target: { value: 'Sunday pause soon' } });
    expect(within(preview()).getByRole('group', { name: 'Sunday pause soon' })).toBeInTheDocument();
    expect(within(preview()).queryByRole('dialog')).toBeNull();
    expect(within(preview()).queryByRole('button')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Warning' }));
    expect(within(preview()).getByText('Important')).toBeInTheDocument();
  });

  it('the preview link is drawn but never navigates (bar and popup), so typed input is never lost', () => {
    render(<AnnouncementForm />);
    fireEvent.change(box('Title'), { target: { value: 'Sunday pause' } });
    fireEvent.change(box('Link text'), { target: { value: 'Details' } });
    fireEvent.change(box(/Link address/), { target: { value: 'https://example.com/status' } });
    for (const kind of ['Bar', 'Popup']) {
      fireEvent.click(screen.getByRole('radio', { name: kind }));
      const link = within(preview()).getByText('Details');
      expect(link, kind).not.toHaveAttribute('href');
      expect(link, kind).toHaveAttribute('aria-disabled', 'true');
      expect(link.closest('a[href]'), kind).toBeNull();
      const click = new MouseEvent('click', { bubbles: true, cancelable: true });
      link.dispatchEvent(click);
      expect(box('Title')).toHaveValue('Sunday pause');
    }
  });

  it('the browser checks the same rules first: field errors, nothing sent', async () => {
    render(<AnnouncementForm />);
    fireEvent.change(box('Link text'), { target: { value: 'Details' } });
    fireEvent.change(box(/Link address/), { target: { value: 'http://example.com' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save announcement' })));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(box('Title')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(MESSAGES.title)).toBeInTheDocument();
    expect(screen.getByText(MESSAGES.linkUrl)).toBeInTheDocument();
    expect(box(/Link address/)).toHaveAccessibleDescription(expect.stringContaining(MESSAGES.linkUrl));
  });

  it('saves a new message (dates as UTC) and goes back to the list', async () => {
    render(<AnnouncementForm />);
    fireEvent.change(box('Title'), { target: { value: 'Sunday pause' } });
    fireEvent.change(screen.getByLabelText('Starts (UTC)'), { target: { value: '2027-03-05T08:00' } });
    fireEvent.click(screen.getByRole('switch', { name: 'On' }));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save announcement' })));
    expect(lastCall()).toEqual({
      url: '/api/admin/announcements',
      method: 'POST',
      body: { kind: 'bar', tone: 'info', title: 'Sunday pause', body: '', linkText: '', linkUrl: '', where: 'dash', audience: 'everyone', enabled: true, startsAt: '2027-03-05T08:00Z', endsAt: null, showOnce: false },
    });
    await waitFor(() => expect(h.push).toHaveBeenCalledWith('/admin/announcements'));
    expect(h.refresh).toHaveBeenCalled();
  });

  it('server field errors show next to their fields', async () => {
    fetchMock.mockImplementationOnce(async () => json({ error: MESSAGES.order, fields: { endsAt: MESSAGES.order } }, 400));
    render(<AnnouncementForm />);
    fireEvent.change(box('Title'), { target: { value: 'Sunday pause' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save announcement' })));
    expect(screen.getByLabelText('Ends (UTC)')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByText(MESSAGES.order)).toBeInTheDocument();
    expect(h.push).not.toHaveBeenCalled();
  });

  it('a server error without fields shows as one message', async () => {
    fetchMock.mockImplementationOnce(async () => json({ error: 'Something went wrong. Please try again.' }, 500));
    render(<AnnouncementForm />);
    fireEvent.change(box('Title'), { target: { value: 'Sunday pause' } });
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save announcement' })));
    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong. Please try again.');
  });

  it('edit: starts from the saved message (UTC times) and sends a PATCH', async () => {
    admin();
    render(await EditPage(idp('2')));
    expect(box('Title')).toHaveValue('Maintenance');
    expect(screen.getByRole('radio', { name: 'Popup' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Warning' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Signed-in users' })).toBeChecked();
    expect(screen.getByLabelText('Starts (UTC)')).toHaveValue('2099-03-05T08:00');
    expect(screen.getByRole('checkbox', { name: 'Show once per person' })).toBeChecked();
    expect(screen.getByRole('link', { name: 'Cancel' })).toHaveAttribute('href', '/admin/announcements');
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save announcement' })));
    const c = lastCall();
    expect(c.url).toBe('/api/admin/announcements/2');
    expect(c.method).toBe('PATCH');
    expect(c.body).toMatchObject({ title: 'Maintenance', kind: 'popup', startsAt: '2099-03-05T08:00Z', showOnce: true });
  });
});
