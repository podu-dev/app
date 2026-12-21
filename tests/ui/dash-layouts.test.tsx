import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setFakeAdmins } from '../helpers/session';
import { render, screen, within } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { seenKey, type Announcement } from '@/lib/announcements/rules';

const h = vi.hoisted(() => ({
  session: null as null | { user: { id: number; login: string } },
  pathname: '/pods',
  dashCounts: vi.fn(async (_db: unknown, _id: number, admin: boolean) => ({
    pods: 2,
    openRequests: 1,
    limit: 15,
    admin: admin ? { openReports: 2, openQueue: 3 } : null,
  })),
  signOut: vi.fn(async () => undefined),
  getDeps: vi.fn(() => ({ db: {} })),
  sessionReads: 0,
  rows: [] as Announcement[],
  active: vi.fn(async () => h.rows),
  signInLogin: vi.fn(async (_db: unknown, u: { provider: string; login: string }) => ({ provider: u.provider, login: `${u.login}-at-${u.provider}` })),
}));
vi.mock('@/lib/admin/guard', async (orig) => ({ ...(await orig<typeof import('@/lib/admin/guard')>()), isAdminUser: (await import('../helpers/session')).fakeIsAdminUser }));
vi.mock('@/auth', () => ({
  auth: async () => {
    h.sessionReads++;
    return (await import('../helpers/session')).withSignIn(h.session);
  },
  signOut: h.signOut,
}));
vi.mock('@/lib/announcements/read', () => ({ activeAnnouncements: h.active }));
vi.mock('@/lib/deps', () => ({ getDeps: h.getDeps }));
vi.mock('@/lib/account/sign-ins', () => ({ signInLogin: h.signInLogin }));
vi.mock('@/lib/dash/counts', async (orig) => ({ ...(await orig<typeof import('@/lib/dash/counts')>()), dashCounts: h.dashCounts }));
vi.mock('@/app/fonts', () => ({ display: { variable: 'd' }, body: { variable: 'b' }, mono: { variable: 'm' } }));
vi.mock('next/navigation', () => ({
  usePathname: () => h.pathname,
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT ${url}`);
  },
}));

import DashLayout from '@/app/(dash)/layout';
import SlimLayout from '@/app/(slim)/layout';
import RootLayout from '@/app/layout';
import { signOutAction } from '@/lib/auth/sign-out';

const USER = { user: { id: 9, login: 'octo' } };
const ADMIN = { user: { id: 1, login: 'boss' } };

beforeEach(() => {
  setFakeAdmins(1);
  h.session = null;
  h.pathname = '/pods';
  h.dashCounts.mockClear();
  h.signOut.mockClear();
  h.sessionReads = 0;
  h.rows = [];
  h.active.mockClear();
});
afterEach(() => vi.unstubAllEnvs());

const dash = async () => render(await DashLayout({ children: <p>page body</p> }));

describe('(dash) layout: the signed-in chrome', () => {
  const sidebar = () => screen.getByRole('navigation', { name: 'Dashboard' });

  it('the account menu shows the account signed in with: its mark and its login at that provider', async () => {
    h.session = USER;
    await dash();
    // One account button, at the sidebar's foot (in the top band on phones).
    const buttons = screen.getAllByRole('button', { name: 'Account menu for octo-at-github (GitHub)' });
    expect(buttons).toHaveLength(1);
    for (const b of buttons) expect(b).toHaveAttribute('title', 'GitHub @octo-at-github');
    expect(document.querySelector('svg[data-provider="github"]')).not.toBeNull();
  });

  it('a failed sign-in read keeps the chrome, with the account login and the session provider', async () => {
    h.session = USER;
    h.signInLogin.mockRejectedValueOnce(new Error('db down'));
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await dash();
    expect(screen.getAllByRole('button', { name: /account menu/i })[0]).toHaveAttribute('title', 'GitHub @octo');
    log.mockRestore();
  });

  it('a user: sidebar with counts, breadcrumbs, the page in main#main, no phone tab bar or drawer; no Admin anywhere', async () => {
    h.session = USER;
    await dash();
    expect(within(sidebar()).getByRole('link', { name: 'My Pods (2 pods)' })).toBeInTheDocument();
    expect(within(sidebar()).getByRole('link', { name: 'Requests (1 open)' })).toBeInTheDocument();
    expect(screen.getByRole('navigation', { name: 'Breadcrumb' })).toBeInTheDocument();
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main');
    expect(within(screen.getByRole('main')).getByText('page body')).toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Dashboard tabs' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Menu' })).toBeNull();
    expect(screen.getByText('Pods used')).toBeInTheDocument();
    expect(screen.queryByText('Admin')).toBeNull();
    expect(h.dashCounts).toHaveBeenCalledWith(expect.anything(), 9, false);
  });

  it('a user on an admin URL (the page answers 404 itself): still no Admin strip or flags', async () => {
    h.session = USER;
    h.pathname = '/admin/users';
    vi.stubEnv('DNS_DRY_RUN', '1');
    await dash();
    expect(screen.queryByRole('navigation', { name: 'Admin sections' })).toBeNull();
    expect(screen.queryByText('DNS dry-run on')).toBeNull();
  });

  it('the server-rendered page for a non-admin carries no admin counts, links or flags', async () => {
    h.session = USER;
    h.pathname = '/admin';
    vi.stubEnv('DNS_DRY_RUN', '1');
    vi.stubEnv('PRELAUNCH', '1');
    const html = renderToStaticMarkup(await DashLayout({ children: null }));
    expect(html).not.toMatch(/href="\/admin/);
    expect(html).not.toContain('(2 open)');
    expect(html).not.toContain('dry-run');
    expect(html).not.toContain('Reports');
  });

  it('an admin (in the admins table): the Admin group with counts from the same single query', async () => {
    h.session = ADMIN;
    h.pathname = '/admin/users';
    await dash();
    const group = within(sidebar()).getByRole('list', { name: 'Admin' });
    expect(within(group).getByRole('link', { name: 'Reports (2 open)' })).toBeInTheDocument();
    expect(within(group).getByRole('link', { current: 'page' })).toHaveAttribute('href', '/admin/users');
    expect(h.dashCounts).toHaveBeenCalledTimes(1);
    expect(h.dashCounts).toHaveBeenCalledWith(expect.anything(), 1, true);
  });

  it('an admin on an admin page: the Site group and the flags that are on', async () => {
    h.session = ADMIN;
    h.pathname = '/admin';
    vi.stubEnv('DNS_DRY_RUN', '1');
    vi.stubEnv('PRELAUNCH', '');
    await dash();
    expect(screen.getByRole('list', { name: 'Site' })).toBeInTheDocument();
    expect(screen.getByText('DNS dry-run on')).toBeInTheDocument();
    expect(screen.queryByText('Early access on')).toBeNull();
  });

  it('a user whose sign-in account is not in the admins table never gets Admin, whatever else says so', async () => {
    setFakeAdmins();
    h.session = ADMIN;
    await dash();
    expect(screen.queryByText('Admin')).toBeNull();
    expect(h.dashCounts).toHaveBeenCalledWith(expect.anything(), 1, false);
  });

  it('Host guides points at the public site from PUBLIC_SITE_URL', async () => {
    vi.stubEnv('PUBLIC_SITE_URL', 'https://www.podu.dev');
    h.session = USER;
    await dash();
    expect(screen.getAllByRole('link', { name: /^Host guides/, hidden: true })[0]).toHaveAttribute('href', 'https://www.podu.dev/guides');
  });

  it('the count query failing still draws the chrome (labels without numbers) and logs it', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    h.session = USER;
    h.dashCounts.mockRejectedValueOnce(new Error('db down'));
    await dash();
    expect(within(sidebar()).getByRole('link', { name: 'My Pods' })).toBeInTheDocument();
    expect(log).toHaveBeenCalledTimes(1);
    log.mockRestore();
  });

  it('signed out (the page itself redirects): only the slim chrome, nothing read', async () => {
    await dash();
    expect(screen.queryAllByRole('navigation')).toHaveLength(0);
    expect(screen.getByRole('link', { name: 'Podu' })).toHaveAttribute('href', '/');
    expect(screen.getByRole('main')).toHaveAttribute('id', 'main');
    expect(h.dashCounts).not.toHaveBeenCalled();
  });

  it('sign out posts: every rendered Sign out is a submit button in a form, with no link to a sign-out URL', async () => {
    h.session = USER;
    const html = renderToStaticMarkup(await DashLayout({ children: null }));
    const d = new DOMParser().parseFromString(html, 'text/html');
    const buttons = [...d.querySelectorAll('button')].filter((b) => b.textContent === 'Sign out');
    expect(buttons).toHaveLength(1); // the account menu at the sidebar's foot
    for (const b of buttons) {
      expect(b.getAttribute('type')).toBe('submit');
      expect(b.closest('form')).not.toBeNull();
    }
    expect(html).not.toMatch(/href="[^"]*signout/i);
  });
});

let nextId = 1;
const DAY = 86_400_000;
/** An announcement showing now; newer ones get a later created time. */
function mk(over: Partial<Announcement>): Announcement {
  const id = nextId++;
  const t = new Date(Date.now() - DAY + id * 1000);
  return {
    id,
    kind: 'bar',
    tone: 'info',
    title: `Message ${id}`,
    body: '',
    linkText: null,
    linkUrl: null,
    where: 'both',
    audience: 'everyone',
    enabled: true,
    startsAt: null,
    endsAt: null,
    showOnce: false,
    createdAt: t,
    updatedAt: t,
    ...over,
  };
}
const SEED_BAR = () => mk({ title: 'Podu opens on 9 February 2027.', body: 'You can look around; claiming opens on launch day.' });
const SEED_POPUP = () => mk({ kind: 'popup', title: 'Podu opens on 9 February 2027', body: 'You can look around; claiming opens on launch day.', showOnce: true });
/** Every audience and kind: the newest of each audience is newer than the one before. */
const ALL = () => [
  SEED_BAR(),
  SEED_POPUP(),
  mk({ title: 'For signed-in users', audience: 'signed_in' }),
  mk({ kind: 'popup', title: 'Popup for signed-in users', audience: 'signed_in' }),
  mk({ title: 'For admins', audience: 'admins' }),
  mk({ kind: 'popup', title: 'Popup for admins', audience: 'admins' }),
  mk({ title: 'Only on www', where: 'www' }),
];

const doc = (html: string) => new DOMParser().parseFromString(html, 'text/html').body;
const bars = (b: HTMLElement) => [...b.querySelectorAll('aside[data-launch-bar]')];
const dialogs = (b: HTMLElement) => [...b.querySelectorAll('dialog')];
const dashHtml = async () => doc(renderToStaticMarkup(await DashLayout({ children: <p>page body</p> })));
const slimHtml = async () => doc(renderToStaticMarkup(await SlimLayout({ children: <p>slim body</p> })));
const only = (b: HTMLElement) => {
  expect(bars(b)).toHaveLength(1);
  expect(dialogs(b)).toHaveLength(1);
  return { bar: bars(b)[0].querySelector('b')!.textContent, popup: dialogs(b)[0].querySelector('h2')!.textContent };
};

describe('(slim) layout: sign-in and report', () => {
  it('passes the page through: each page brings its own chrome (sign-in its split, report the slim header)', async () => {
    render(await SlimLayout({ children: <p>slim body</p> }));
    expect(screen.getByText('slim body')).toBeInTheDocument();
    expect(screen.queryAllByRole('navigation')).toHaveLength(0);
    expect(screen.queryByRole('banner')).toBeNull();
  });

  it('the announcements for everyone, first, before the page; never the session', async () => {
    h.rows = ALL();
    h.session = ADMIN;
    const b = await slimHtml();
    expect(only(b)).toEqual({ bar: 'Podu opens on 9 February 2027.', popup: 'Podu opens on 9 February 2027' });
    expect(b.firstElementChild).toBe(bars(b)[0]);
    expect(bars(b)[0].textContent).toBe('Podu opens on 9 February 2027. You can look around; claiming opens on launch day.');
    expect(h.sessionReads).toBe(0);
  });

  it('nothing to show (or a failed read, which gives []): no bar, no popup, the page still renders', async () => {
    const b = await slimHtml();
    expect(bars(b)).toHaveLength(0);
    expect(dialogs(b)).toHaveLength(0);
    expect(b.textContent).toContain('slim body');
  });
});

describe('(dash) layout: one bar and one popup for the viewer', () => {
  it('signed out: the ones for everyone, above the slim chrome', async () => {
    h.rows = ALL();
    const b = await dashHtml();
    expect(only(b)).toEqual({ bar: 'Podu opens on 9 February 2027.', popup: 'Podu opens on 9 February 2027' });
    expect(b.firstElementChild).toBe(bars(b)[0]);
  });

  it('a user: the newest for signed-in users; never the admin ones', async () => {
    h.rows = ALL();
    h.session = USER;
    const b = await dashHtml();
    expect(only(b)).toEqual({ bar: 'For signed-in users', popup: 'Popup for signed-in users' });
    expect(b.innerHTML).not.toContain('admins');
    expect(b.innerHTML).not.toContain('Only on www');
  });

  it('an admin: the newest overall, admin-only ones included', async () => {
    h.rows = ALL();
    h.session = ADMIN;
    const b = await dashHtml();
    expect(only(b)).toEqual({ bar: 'For admins', popup: 'Popup for admins' });
    expect(b.firstElementChild).toBe(bars(b)[0]);
  });

  it('a user with only the seed rows: the seed bar and popup, once each', async () => {
    h.rows = [SEED_BAR(), SEED_POPUP()];
    h.session = USER;
    expect(only(await dashHtml())).toEqual({ bar: 'Podu opens on 9 February 2027.', popup: 'Podu opens on 9 February 2027' });
  });

  it('the popup uses the row\'s show-once key: closed once in this browser, it stays closed until edited', async () => {
    const showModal = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    });
    HTMLDialogElement.prototype.showModal = showModal;
    const p = SEED_POPUP();
    h.rows = [p];
    h.session = USER;
    window.localStorage.setItem(seenKey(p), '1');
    const first = render(await DashLayout({ children: null }));
    await new Promise((r) => setTimeout(r, 400));
    expect(showModal).not.toHaveBeenCalled();
    first.unmount();
    h.rows = [{ ...p, updatedAt: new Date(p.updatedAt.getTime() + 1000) }];
    render(await DashLayout({ children: null }));
    await new Promise((r) => setTimeout(r, 400));
    expect(showModal).toHaveBeenCalledTimes(1);
    window.localStorage.clear();
  });

  it('nothing to show: no bar or popup, the chrome as usual', async () => {
    h.session = USER;
    const b = await dashHtml();
    expect(bars(b)).toHaveLength(0);
    expect(dialogs(b)).toHaveLength(0);
    expect(b.querySelector('main#main')).not.toBeNull();
  });
});

describe('root layout: skip link only', () => {
  const body = () => doc(renderToStaticMarkup(<RootLayout>page</RootLayout>));

  it('the first thing in the body is a skip link to #main', () => {
    const first = body().firstElementChild!;
    expect(first.tagName).toBe('A');
    expect(first.getAttribute('href')).toBe('#main');
    expect(first.textContent).toBe('Skip to content');
  });

  it('no bar or popup of its own (each route group draws them), and it reads neither the session nor announcements', () => {
    h.rows = ALL();
    vi.stubEnv('PRELAUNCH', '1');
    const b = body();
    expect(b.querySelector('aside')).toBeNull();
    expect(b.querySelector('dialog')).toBeNull();
    expect(h.sessionReads).toBe(0);
    expect(h.active).not.toHaveBeenCalled();
  });
});

describe('sign-out action', () => {
  it('is a server action that signs out to /signin', async () => {
    expect(readFileSync('src/lib/auth/sign-out.ts', 'utf8').startsWith("'use server';")).toBe(true);
    await signOutAction();
    expect(h.signOut).toHaveBeenCalledWith({ redirectTo: '/signin' });
  });
});
