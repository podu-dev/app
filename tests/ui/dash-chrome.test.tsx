import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

const h = vi.hoisted(() => ({ pathname: '/pods' }));
vi.mock('next/navigation', () => ({ usePathname: () => h.pathname }));

import { Sidebar } from '@/components/dash/sidebar';
import { AccountMenu } from '@/components/dash/account-menu';
import { Breadcrumbs } from '@/components/dash/breadcrumbs';
import { CrumbBar } from '@/components/dash/crumb-bar';
import { CrumbProvider, PageCrumb } from '@/components/dash/page-crumb';
import { ADMIN_NAV } from '@/components/dash/nav';
import type { DashCounts } from '@/lib/dash/counts';

const USER = { id: 583231, login: 'octo', admin: false };
const ADMIN = { id: 1, login: 'boss', admin: true };
const GUIDES = 'https://www.podu.dev/guides';
const COUNTS: DashCounts = { pods: 2, openRequests: 1, limit: 15, admin: null };
const ADMIN_COUNTS: DashCounts = { pods: 3, openRequests: 0, limit: 15, admin: { openReports: 2, openQueue: 4 } };
const css = () => readFileSync('src/components/dash/dash.module.css', 'utf8');

const side = (over: Partial<Parameters<typeof Sidebar>[0]> = {}) =>
  render(<Sidebar viewer={USER} counts={COUNTS} guidesUrl={GUIDES} signOutAction={vi.fn()} {...over} />);
const dashNav = () => screen.getByRole('navigation', { name: 'Dashboard' });
const currentHrefs = (root: HTMLElement) =>
  within(root)
    .getAllByRole('link')
    .filter((a) => a.getAttribute('aria-current') === 'page')
    .map((a) => a.getAttribute('href'));

beforeEach(() => {
  h.pathname = '/pods';
});

describe('Sidebar', () => {
  it('wordmark links to My Pods; Claim a pod is the button above; a user gets My Pods, Requests, Account and no Admin group', () => {
    side();
    expect(screen.getByRole('link', { name: 'Podu, go to My Pods' })).toHaveAttribute('href', '/pods');
    const claim = screen.getByRole('link', { name: 'Claim a pod' });
    expect(claim).toHaveAttribute('href', '/claim');
    expect(dashNav()).not.toContainElement(claim);
    expect(within(dashNav()).getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['/pods', '/requests', '/account']);
    expect(screen.queryByText('Admin')).toBeNull();
    expect(screen.queryByRole('list', { name: 'Admin' })).toBeNull();
  });

  it('an admin also gets the Admin and Site groups in their order', () => {
    side({ viewer: ADMIN, counts: ADMIN_COUNTS });
    const group = within(dashNav()).getByRole('list', { name: 'Admin' });
    expect(within(group).getAllByRole('link').map((a) => a.textContent?.replace(/\d.*$/, ''))).toEqual(['Overview', 'Reports', 'Request queue', 'Pods', 'Users', 'Reserved names']);
    const site = within(dashNav()).getByRole('list', { name: 'Site' });
    expect(within(site).getAllByRole('link').map((a) => a.textContent)).toEqual([
      'Announcements',
      'Email',
      'System',
      'Audit log',
    ]);
    expect(ADMIN_NAV.map((i) => i.href)).toEqual([
      '/admin',
      '/admin/reports',
      '/admin/queue',
      '/admin/pods',
      '/admin/users',
      '/admin/reserved',
      '/admin/announcements',
      '/admin/mail',
      '/admin/system',
      '/admin/audit',
    ]);
  });

  it('counts: pods always (0 too), open requests only when there are some; spoken with their meaning', () => {
    side();
    expect(within(dashNav()).getByRole('link', { name: 'My Pods (2 pods)' })).toBeInTheDocument();
    expect(within(dashNav()).getByRole('link', { name: 'Requests (1 open)' })).toBeInTheDocument();
  });

  it('zero open requests: no Requests number; one pod: "1 pod"', () => {
    side({ counts: { pods: 1, openRequests: 0, limit: 15, admin: null } });
    expect(within(dashNav()).getByRole('link', { name: 'My Pods (1 pod)' })).toBeInTheDocument();
    expect(within(dashNav()).getByRole('link', { name: 'Requests' })).toBeInTheDocument();
  });

  it('no counts (the query failed): plain labels, also in the Admin group', () => {
    side({ viewer: ADMIN, counts: null });
    expect(within(dashNav()).getByRole('link', { name: 'My Pods' })).toBeInTheDocument();
    expect(within(dashNav()).getByRole('link', { name: 'Reports' })).toBeInTheDocument();
  });

  it('admin counts: open reports in the "hot" style, the open queue beside Request queue; none when zero', () => {
    const { unmount } = side({ viewer: ADMIN, counts: ADMIN_COUNTS });
    const group = within(dashNav()).getByRole('list', { name: 'Admin' });
    const reports = within(group).getByRole('link', { name: 'Reports (2 open)' });
    expect(reports.querySelector('[aria-hidden="true"]:not(svg)')!.className).toMatch(/hot/);
    expect(within(group).getByRole('link', { name: 'Request queue (4 open)' })).toHaveAttribute('href', '/admin/queue');
    unmount();
    side({ viewer: ADMIN, counts: { ...ADMIN_COUNTS, admin: { openReports: 0, openQueue: 0 } } });
    expect(within(screen.getByRole('list', { name: 'Admin' })).getByRole('link', { name: 'Reports' })).toBeInTheDocument();
  });

  it('current section has aria-current, also on sub-pages; Overview only on /admin itself; System also on DNS', () => {
    const cases: [string, string[]][] = [
      ['/pods', ['/pods']],
      ['/pods/alice', ['/pods']],
      ['/requests/new', ['/requests']],
      ['/admin', ['/admin']],
      ['/admin/users', ['/admin/users']],
      ['/admin/pods/alice', ['/admin/pods']],
      ['/admin/ns', ['/admin/queue']],
      ['/admin/mx', ['/admin/queue']],
      ['/admin/names', ['/admin/queue']],
      ['/admin/system', ['/admin/system']],
      ['/admin/dns', ['/admin/system']],
      ['/admin/export', []],
      ['/account', ['/account']],
    ];
    for (const [path, want] of cases) {
      h.pathname = path;
      const { unmount } = side({ viewer: ADMIN, counts: ADMIN_COUNTS });
      expect([path, currentHrefs(dashNav())]).toEqual([path, want]);
      unmount();
    }
  });

  it('Claim a pod has aria-current on /claim', () => {
    h.pathname = '/claim';
    side();
    expect(screen.getByRole('link', { name: 'Claim a pod' })).toHaveAttribute('aria-current', 'page');
    expect(currentHrefs(dashNav())).toEqual([]);
  });

  it('the foot holds Host guides (new tab) and the account button', () => {
    side();
    const guides = screen.getByRole('link', { name: 'Host guides (opens in a new tab)' });
    expect(guides).toHaveAttribute('href', GUIDES);
    expect(guides).toHaveAttribute('target', '_blank');
    expect(screen.getByRole('button', { name: 'Account menu for octo' })).toBeInTheDocument();
  });

  it('Pods used: the used count against the limit and what is left; none without counts', () => {
    const { unmount } = side();
    expect(screen.getByText('Pods used')).toBeInTheDocument();
    expect(screen.getByText('2 / 15')).toBeInTheDocument();
    expect(screen.getByText('13 more you can claim')).toBeInTheDocument();
    unmount();
    const r = side({ counts: { pods: 2, openRequests: 0, limit: 2, admin: null } });
    expect(screen.getByText('No more pods left to claim')).toBeInTheDocument();
    r.unmount();
    side({ counts: null });
    expect(screen.queryByText('Pods used')).toBeNull();
  });

  it('phones: one dark band at the top; from 820 px a sticky column; nav items are 44px targets', () => {
    expect(css()).toMatch(/\.side \{[^}]*background: var\(--night\)/);
    expect(css()).toMatch(/@media \(min-width: 820px\) \{[\s\S]*\.side \{[^}]*position: sticky/);
    expect(css()).toMatch(/\.sideNav \{[^}]*overflow-x: auto/);
    expect(css()).not.toMatch(/\.navItem \{ min-height: (3\d|4[0-3])px/);
  });
});

describe('AccountMenu', () => {
  const menu = (over: Partial<Parameters<typeof AccountMenu>[0]> = {}) =>
    render(
      <>
        <AccountMenu viewer={USER} guidesUrl={GUIDES} signOutAction={vi.fn()} {...over} />
        <a href="/after">after</a>
      </>,
    );
  const open = () => {
    const button = screen.getByRole('button', { name: /octo/ });
    fireEvent.click(button);
    return button;
  };

  it('a disclosure button: aria-expanded and aria-controls; the menu is hidden until opened', () => {
    menu();
    const button = screen.getByRole('button', { name: /octo/ });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    const list = document.getElementById(button.getAttribute('aria-controls')!)!;
    expect(list).not.toBeVisible();
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(list).toBeVisible();
  });

  it('items: who is signed in, Account and data, Host guides, Help (support email), Sign out; no Admin in the top bar menu', () => {
    menu({ viewer: { ...USER, admin: true } });
    open();
    expect(screen.getByRole('link', { name: 'Account and data' })).toHaveAttribute('href', '/account');
    expect(screen.getByRole('link', { name: /^Help/ })).toHaveAttribute('href', 'mailto:support@podu.dev');
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Admin' })).toBeNull();
    const guides = screen.getByRole('link', { name: 'Host guides (opens in a new tab)' });
    expect(guides).toHaveAttribute('href', GUIDES);
    expect(guides).toHaveAttribute('target', '_blank');
    expect(guides.getAttribute('rel')).toMatch(/\bnoopener\b/);
  });

  it('avatar: an initials badge, no image and no request to GitHub', () => {
    menu();
    const button = screen.getByRole('button', { name: 'Account menu for octo' });
    expect(button.querySelector('img')).toBeNull();
    const badge = button.querySelector('[data-avatar]')!;
    expect(badge).toHaveTextContent(/^O$/);
    expect(badge).toHaveAttribute('aria-hidden', 'true');
    expect(document.body.innerHTML).not.toContain('avatars.githubusercontent.com');
  });

  it('a 39-character login is kept whole in the name and the title, cut with an ellipsis on screen', () => {
    const login = 'a-very-long-github-login-name-39-chars1';
    menu({ viewer: { ...USER, login } });
    const button = screen.getByRole('button', { name: `Account menu for ${login}` });
    expect(button).toHaveAttribute('title', login);
    expect(css()).toMatch(/\.login \{[^}]*text-overflow: ellipsis/);
  });

  it('shows the account signed in with: its provider mark and its login there, named for screen readers and in the title', () => {
    menu({ viewer: { ...USER, signIn: { provider: 'gitlab', login: 'octo-gl' } } });
    const button = screen.getByRole('button', { name: 'Account menu for octo-gl (GitLab)' });
    expect(button).toHaveAttribute('title', 'GitLab @octo-gl');
    // The badge still comes from the account login.
    expect(button.querySelector('[data-avatar]')).toHaveTextContent(/^O$/);
    fireEvent.click(button);
    const mark = document.querySelector('svg[data-provider]')!;
    expect(mark).toHaveAttribute('data-provider', 'gitlab');
    expect(mark).toHaveAttribute('aria-hidden', 'true');
    expect(mark.parentElement).toHaveTextContent('octo-gl');
  });

  it('Escape closes it and returns focus to the button', () => {
    menu();
    const button = open();
    screen.getByRole('link', { name: 'Account and data' }).focus();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveFocus();
  });

  it('a click outside closes it; a click inside does not', () => {
    menu();
    const button = open();
    fireEvent.pointerDown(screen.getByRole('link', { name: 'Account and data' }));
    expect(button).toHaveAttribute('aria-expanded', 'true');
    fireEvent.pointerDown(document.body);
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });

  it('tabbing out of the menu closes it', () => {
    menu();
    const button = open();
    const signOut = screen.getByRole('button', { name: 'Sign out' });
    fireEvent.blur(signOut, { relatedTarget: screen.getByRole('link', { name: 'after' }) });
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });

  it('moving focus within the menu keeps it open', () => {
    menu();
    const button = open();
    fireEvent.blur(button, { relatedTarget: screen.getByRole('link', { name: 'Account and data' }) });
    expect(button).toHaveAttribute('aria-expanded', 'true');
  });

  it('going to another page closes it', () => {
    const { rerender } = menu();
    const button = open();
    h.pathname = '/claim';
    rerender(
      <>
        <AccountMenu viewer={USER} guidesUrl={GUIDES} signOutAction={vi.fn()} />
        <a href="/after">after</a>
      </>,
    );
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });

  it('Sign out is a submit button in a form that runs the sign-out action (never a GET link)', () => {
    const signOutAction = vi.fn(async () => undefined);
    menu({ signOutAction });
    open();
    const signOut = screen.getByRole('button', { name: 'Sign out' });
    expect(signOut).toHaveAttribute('type', 'submit');
    expect(signOut.closest('form')).not.toBeNull();
    expect(screen.queryByRole('link', { name: /sign out/i })).toBeNull();
    fireEvent.click(signOut);
    expect(signOutAction).toHaveBeenCalledTimes(1);
  });

  it('menu items, nav items, the account button and crumb links are 44px targets', () => {
    for (const cls of ['menuItem', 'navItem', 'crumbLink', 'me']) expect(css()).toMatch(new RegExp(`\\.${cls} \\{[^}]*min-height: (4[4-9]|5\\d)px`));
  });
});

describe('Breadcrumbs', () => {
  const crumbs = () => screen.getByRole('navigation', { name: 'Breadcrumb' });

  it('derives the trail from the route; the last item is the current page (no link)', () => {
    h.pathname = '/pods/alice-blog';
    render(<Breadcrumbs />);
    expect(within(crumbs()).getByRole('link', { name: 'My Pods' })).toHaveAttribute('href', '/pods');
    const here = within(crumbs()).getByText('alice-blog');
    expect(here).toHaveAttribute('aria-current', 'page');
    expect(here.closest('a')).toBeNull();
    expect(within(crumbs()).getAllByRole('listitem')).toHaveLength(2);
  });

  it('a non-admin on an admin path (a 404) gets no Admin crumbs', () => {
    h.pathname = '/admin/users';
    render(<Breadcrumbs />);
    expect(within(crumbs()).queryByRole('link')).toBeNull();
    expect(within(crumbs()).getByText('Page not found')).toHaveAttribute('aria-current', 'page');
  });

  it('admin: Admin › Users', () => {
    h.pathname = '/admin/users';
    render(<Breadcrumbs admin />);
    expect(within(crumbs()).getByRole('link', { name: 'Admin' })).toHaveAttribute('href', '/admin');
    expect(within(crumbs()).getByText('Users')).toHaveAttribute('aria-current', 'page');
  });

  it('a page can rename its crumb with PageCrumb', () => {
    h.pathname = '/pods/alice';
    render(
      <CrumbProvider>
        <Breadcrumbs />
        <PageCrumb label="alice.podu.dev" />
      </CrumbProvider>,
    );
    expect(within(crumbs()).getByText('alice.podu.dev')).toHaveAttribute('aria-current', 'page');
  });

  it('the rename is dropped when the page goes away', () => {
    h.pathname = '/pods/alice';
    const Page = ({ on }: { on: boolean }) => (
      <CrumbProvider>
        <Breadcrumbs />
        {on && <PageCrumb label="Renamed" />}
      </CrumbProvider>
    );
    const { rerender } = render(<Page on />);
    expect(within(crumbs()).getByText('Renamed')).toBeInTheDocument();
    act(() => rerender(<Page on={false} />));
    expect(within(crumbs()).getByText('alice')).toHaveAttribute('aria-current', 'page');
  });
});

describe('CrumbBar', () => {
  it('admin pages show the admin flags that are on', () => {
    h.pathname = '/admin/users';
    render(<CrumbBar admin flags={{ dnsDryRun: true, prelaunch: false }} />);
    expect(screen.getByText('DNS dry-run on')).toBeInTheDocument();
    expect(screen.queryByText('Early access on')).toBeNull();
  });
  it('admin pages show "Early access on" while PRELAUNCH=1', () => {
    h.pathname = '/admin';
    render(<CrumbBar admin flags={{ dnsDryRun: false, prelaunch: true }} />);
    expect(screen.getByText('Early access on')).toBeInTheDocument();
  });

  it('no flags outside admin, nor for non-admins (null)', () => {
    h.pathname = '/pods';
    const { unmount } = render(<CrumbBar admin flags={{ dnsDryRun: true, prelaunch: true }} />);
    expect(screen.queryByText(/on$/)).toBeNull();
    unmount();
    h.pathname = '/admin';
    render(<CrumbBar admin={false} flags={{ dnsDryRun: true, prelaunch: true }} />);
    expect(screen.queryByText(/on$/)).toBeNull();
  });
});
