import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setFakeAdmins } from '../helpers/session';
import { jar } from '../helpers/admin-cookie';
import { hintValue, twoFactorHint } from '@/lib/admin/two-factor-hint';
import type { Announcement } from '@/lib/announcements/rules';
import { renderToStaticMarkup } from 'react-dom/server';

const h = vi.hoisted(() => ({ session: null as null | { user: { id: number; login: string } }, rows: [] as Announcement[] }));
vi.mock('@/lib/admin/guard', async (orig) => ({ ...(await orig<typeof import('@/lib/admin/guard')>()), isAdminUser: (await import('../helpers/session')).fakeIsAdminUser }));
vi.mock('@/auth', () => ({ auth: async () => (await import('../helpers/session')).withSignIn(h.session) }));
vi.mock('@/lib/deps', () => ({ getDeps: () => ({ db: {} }) }));
vi.mock('@/lib/announcements/read', () => ({ activeAnnouncements: async () => h.rows }));

import NotFound, { metadata } from '@/app/not-found';
import { dashOrigin } from '@/lib/origins';

const page = async () => new DOMParser().parseFromString(renderToStaticMarkup(await NotFound()), 'text/html');
/** Links in the page body (the slim header's wordmark link to / is checked on its own). */
const links = (d: Document) => [...d.querySelectorAll('main a')].map((a) => ({ text: a.textContent, href: a.getAttribute('href') }));

beforeEach(() => {
  h.session = null;
  h.rows = [];
  jar.hint = null;
});
afterEach(() => vi.unstubAllEnvs());

const T = new Date(Date.now() - 86_400_000);
const row = (id: number, over: Partial<Announcement>): Announcement => ({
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
  createdAt: new Date(T.getTime() + id * 1000),
  updatedAt: T,
  ...over,
});

describe('branded 404', () => {
  it('is titled "Page not found" and noindex', () => {
    expect(metadata.title).toBe('Page not found');
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });

  it('signed out: one h1 and a "Sign in" button, nothing on www', async () => {
    const d = await page();
    expect([...d.querySelectorAll('h1')].map((e) => e.textContent)).toEqual(["This page isn't here."]);
    expect(links(d)).toEqual([{ text: 'Sign in', href: '/signin' }]);
  });

  it('signed in: a "Go to My Pods" button instead', async () => {
    h.session = { user: { id: 9, login: 'octo' } };
    const d = await page();
    expect(links(d)).toEqual([{ text: 'Go to My Pods', href: '/pods' }]);
    expect(d.body.textContent).toContain('Your pods are always in My Pods.');
  });

  it('slim chrome for everyone: the wordmark header only (no dashboard navigation), the page in main#main', async () => {
    for (const session of [null, { user: { id: 9, login: 'octo' } }]) {
      h.session = session;
      const d = await page();
      expect(d.querySelector('header a[href="/"][aria-label="Podu"]')).not.toBeNull();
      expect(d.querySelectorAll('nav')).toHaveLength(0);
      expect(d.querySelector('main#main h1')).not.toBeNull();
    }
  });

  it('never points at the public site', async () => {
    for (const session of [null, { user: { id: 9, login: 'octo' } }]) {
      h.session = session;
      expect((await page()).body.innerHTML).not.toContain('www.podu.dev');
    }
  });

  it('the button is a 44px touch target (the shared primary button)', async () => {
    expect((await page()).querySelector('main a')?.className).toBeTruthy();
    expect(readFileSync('src/components/button.module.css', 'utf8')).toMatch(/\.primary, [^{]*\{[^}]*min-height: 44px/);
  });

  it('the pointer picture (dashboard host → 404) is hidden from screen readers; one Sign in, in the page only', async () => {
    const d = await page();
    const pic = d.querySelector('main [aria-hidden="true"]')!;
    expect(pic.textContent).toBe(`${new URL(dashOrigin()).host}404`);
    expect([...d.querySelectorAll('a')].filter((a) => a.textContent === 'Sign in')).toHaveLength(1);
    expect(d.querySelector('header a[href="/signin"]')).toBeNull();
  });

  it('draws the viewer\'s one bar and popup itself (it renders outside the route group layouts), before the header', async () => {
    setFakeAdmins(1);
    h.rows = [
      row(1, { title: 'For everyone' }),
      row(2, { kind: 'popup', title: 'Popup for everyone' }),
      row(3, { title: 'For signed-in users', audience: 'signed_in' }),
      row(4, { title: 'For admins', audience: 'admins' }),
    ];
    const cases: [typeof h.session, string][] = [
      [null, 'For everyone'],
      [{ user: { id: 9, login: 'octo' } }, 'For signed-in users'],
      [{ user: { id: 1, login: 'boss' } }, 'For admins'],
    ];
    for (const [session, bar] of cases) {
      h.session = session;
      const d = await page();
      const bars = d.querySelectorAll('aside[data-launch-bar]');
      expect(bars).toHaveLength(1);
      expect(bars[0].querySelector('b')!.textContent).toBe(bar);
      expect(d.querySelectorAll('dialog')).toHaveLength(1);
      expect(d.body.firstElementChild).toBe(bars[0]);
    }
  });

  describe('the two-factor hint', () => {
    const SECRET = 'test-secret-'.repeat(4);
    const owner = { id: 108043975, login: 'owner' };
    const ownerHint = () => hintValue({ provider: 'github', providerAccountId: String(owner.id) }, SECRET);
    beforeEach(() => vi.stubEnv('AUTH_SECRET', SECRET));

    it('the admin account refused for two-factor sees how to get Admin back', async () => {
      h.session = { user: owner };
      jar.hint = ownerHint();
      const d = await page();
      expect(d.querySelector('main')!.textContent).toContain(twoFactorHint('github'));
      expect(twoFactorHint('github')).toBe('Admin needs two-factor authentication on your GitHub account. Turn it on, then sign out and sign in again.');
    });

    it('a GitLab admin account sees the hint naming GitLab', async () => {
      const lab = { id: 5151, login: 'lab-admin', provider: 'gitlab', providerAccountId: '7070' } as unknown as typeof owner;
      h.session = { user: lab };
      jar.hint = hintValue({ provider: 'gitlab', providerAccountId: '7070' }, SECRET);
      const d = await page();
      expect(d.querySelector('main')!.textContent).toContain('Admin needs two-factor authentication on your GitLab account. Turn it on, then sign out and sign in again.');
      expect(d.querySelector('main')!.textContent).not.toContain('GitHub');
    });

    it('nobody else sees it: no cookie, signed out, another account (even another provider of the same user), or a made-up value', async () => {
      const cases: [typeof h.session, string | null][] = [
        [{ user: owner }, null],
        [null, ownerHint()],
        [{ user: { id: 9, login: 'octo' } }, ownerHint()],
        [{ user: { ...owner, provider: 'gitlab', providerAccountId: '9901' } as typeof owner }, ownerHint()],
        [{ user: owner }, hintValue({ provider: 'github', providerAccountId: String(owner.id) }, 'another-secret')],
        [{ user: owner }, 'x'],
      ];
      for (const [session, cookie] of cases) {
        h.session = session;
        jar.hint = cookie;
        expect((await page()).body.textContent).not.toContain('two-factor');
      }
    });

    it('without AUTH_SECRET there is no hint at all', async () => {
      h.session = { user: owner };
      jar.hint = ownerHint();
      vi.stubEnv('AUTH_SECRET', '');
      expect((await page()).body.textContent).not.toContain('two-factor');
    });
  });
});
