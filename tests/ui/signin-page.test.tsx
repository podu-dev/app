import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

const h = vi.hoisted(() => ({
  notice: null as string | null,
  session: null as null | { user: { id: number; login: string } },
  signIn: vi.fn(async () => undefined),
}));

vi.mock('@/auth', () => ({ auth: async () => (await import('../helpers/session')).withSignIn(h.session), signIn: h.signIn }));
// The action's per-address limit is tested with a real database in tests/auth/signin-action-limit.test.ts.
vi.mock('@/lib/deps', () => ({ getDeps: () => ({}) }));
vi.mock('@/lib/auth/signin-notice', () => ({ readSignInNotice: async () => h.notice, writeSignInNotice: async () => {}, clearSignInNotice: async () => {} }));
vi.mock('next/headers', () => ({ headers: async () => new Headers() }));
vi.mock('@/lib/api/limit', () => ({
  limitByIp: async () => null,
  SIGN_IN_LIMIT: { bucket: 'auth', windows: [], error: 'Too many sign-in attempts. Wait a minute and try again.' },
}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));

import SignInPage, { metadata } from '@/app/(slim)/signin/page';
import { signInWithGitHub, signInWithGitLab } from '@/app/(slim)/signin/actions';

type Params = Record<string, string | string[] | undefined>;
const page = async (params: Params = {}) => {
  const html = renderToStaticMarkup(await SignInPage({ searchParams: Promise.resolve(params) }));
  return new DOMParser().parseFromString(html, 'text/html');
};

beforeEach(() => {
  h.session = null;
  h.signIn.mockClear();
});
afterEach(() => {
  delete process.env.PUBLIC_SITE_URL;
  vi.unstubAllEnvs();
});

describe('/signin, signed out', () => {
  it('is titled "Sign in" (→ "Sign in · Podu") and noindex', () => {
    expect(metadata.title).toBe('Sign in');
    expect(metadata.robots).toEqual({ index: false, follow: false });
  });

  it('one h1, one line on what Podu is, and "Sign in with GitHub" as the only action, in a form', async () => {
    const d = await page();
    expect([...d.querySelectorAll('h1')].map((e) => e.textContent)).toEqual(['Sign in to Podu']);
    expect(d.body.textContent).toContain('point it at Vercel, Netlify, GitHub Pages or your own server');
    const buttons = [...d.querySelectorAll('button')];
    expect(buttons.map((b) => b.textContent?.trim())).toEqual(['Sign in with GitHub']);
    expect(buttons[0].getAttribute('type')).toBe('submit');
    expect(buttons[0].querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    // GitLab is off: the copy names GitHub only.
    expect(d.querySelector('p[class*="intro"]')?.textContent).toBe(
      'Use your GitHub account.',
    );
    expect(buttons[0].closest('form')).not.toBeNull();
  });

  it('shows "Sign in with GitLab", in its own POST form, only when both GitLab variables are set', async () => {
    vi.stubEnv('AUTH_GITLAB_ID', 'gl-id');
    vi.stubEnv('AUTH_GITLAB_SECRET', '');
    expect([...(await page()).querySelectorAll('button')].map((b) => b.textContent?.trim())).toEqual(['Sign in with GitHub']);
    vi.stubEnv('AUTH_GITLAB_SECRET', 'gl-secret');
    const d = await page({ callbackUrl: '/claim?name=alice' });
    const buttons = [...d.querySelectorAll('button')];
    expect(buttons.map((b) => b.textContent?.trim())).toEqual(['Sign in with GitHub', 'Sign in with GitLab']);
    const form = buttons[1].closest('form')!;
    expect(form).not.toBe(buttons[0].closest('form'));
    expect(buttons[1].getAttribute('type')).toBe('submit');
    expect(form.querySelector<HTMLInputElement>('input[name="callbackUrl"]')?.value).toBe('/claim?name=alice');
    expect(buttons[1].querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    expect(buttons[1].querySelector('svg')?.getAttribute('data-provider')).toBe('gitlab');
    // Both providers on: the intro and the age rule name both, and say one account per person.
    expect(d.querySelector('p[class*="intro"]')?.textContent).toBe(
      'Use your GitHub or GitLab account. Same email, same Podu account.',
    );
    expect(d.body.textContent).toContain('Your GitHub or GitLab account must be at least 30 days old.');
  });

  it('never links to the Auth.js sign-in endpoint with a GET', async () => {
    const d = await page({ callbackUrl: '/claim?name=alice' });
    const hrefs = [...d.querySelectorAll('a')].map((a) => a.getAttribute('href') ?? '');
    expect(hrefs.some((x) => x.includes('/api/auth'))).toBe(false);
  });

  it('carries the sanitised callbackUrl in the form', async () => {
    const value = async (callbackUrl: string | undefined) => (await page({ callbackUrl })).querySelector<HTMLInputElement>('form input[name="callbackUrl"]')?.value;
    expect(await value('/claim?name=alice')).toBe('/claim?name=alice');
    expect(await value('//evil.com')).toBe('/pods');
    expect(await value('https://evil.com')).toBe('/pods');
    expect(await value(undefined)).toBe('/pods');
  });

  it('states the 30-day account-age rule and the pod limit in small text', async () => {
    const d = await page();
    expect(d.body.textContent).toContain('Your GitHub account must be at least 30 days old.');
    expect(d.body.textContent).toContain('Up to 15 pods per account.');
  });

  it('early access (PRELAUNCH=1): the pod limit line says 2, the early-access default', async () => {
    vi.stubEnv('PRELAUNCH', '1');
    const d = await page();
    expect(d.body.textContent).toContain('Up to 2 pods per account.');
  });

  it('links Terms, Rules and Privacy on the public site as absolute links, and the report form', async () => {
    const d = await page();
    const link = (name: string) => [...d.querySelectorAll('a')].find((a) => a.textContent === name)?.getAttribute('href');
    expect(link('Terms')).toBe('https://www.podu.dev/terms');
    expect(link('Rules')).toBe('https://www.podu.dev/rules');
    expect(link('Privacy Policy')).toBe('https://www.podu.dev/privacy');
    expect(link('Report abuse')).toBe('/report');
    process.env.PUBLIC_SITE_URL = 'https://staging.example.dev';
    expect((await page()).querySelector('a[href="https://staging.example.dev/terms"]')).not.toBeNull();
  });

  it('shows a known Auth.js error as a plain sentence, never echoing the raw value', async () => {
    const denied = await page({ error: 'AccessDenied' });
    expect(denied.querySelector('[role="alert"]')?.textContent).toBe("Sign-in didn't go through. Try again, or write to support@podu.dev if it keeps happening.");
    const other = await page({ error: '<script>x</script>' });
    expect(other.querySelector('[role="alert"]')?.textContent).toBe("Sign-in didn't work this time. Please try again.");
    expect(other.body.innerHTML).not.toContain('<script>x');
    expect((await page()).querySelector('[role="alert"]')).toBeNull();
  });

  it('the sign-in notice cookie carries the reason (never the URL): the limit and a missing verified email', async () => {
    h.notice = 'RateLimited';
    expect((await page()).querySelector('[role="alert"]')?.textContent).toBe('Too many sign-in attempts. Wait a minute and try again.');
    h.notice = 'NoVerifiedEmail';
    expect((await page()).querySelector('[role="alert"]')?.textContent).toBe(
      'Podu needs a verified email address on the account you sign in with. Verify one at GitHub or GitLab, then try again.',
    );
    h.notice = null;
    // ?error=RateLimited in the URL is no longer a code of ours.
    expect((await page({ error: 'RateLimited' })).querySelector('[role="alert"]')?.textContent).toBe("Sign-in didn't work this time. Please try again.");
  });
});

describe('/signin, signed in', () => {
  it('goes straight to the sanitised callbackUrl, or My Pods', async () => {
    h.session = { user: { id: 9, login: 'octo' } };
    await expect(SignInPage({ searchParams: Promise.resolve({ callbackUrl: '/claim?name=alice' }) })).rejects.toThrow('REDIRECT /claim?name=alice');
    await expect(SignInPage({ searchParams: Promise.resolve({ callbackUrl: '//evil.com' }) })).rejects.toThrow('REDIRECT /pods');
    await expect(SignInPage({ searchParams: Promise.resolve({ callbackUrl: '/signin?callbackUrl=/signin' }) })).rejects.toThrow('REDIRECT /pods');
    await expect(SignInPage({ searchParams: Promise.resolve({}) })).rejects.toThrow('REDIRECT /pods');
  });
});

describe('the sign-in action (POST, server side)', () => {
  const form = (callbackUrl?: string) => {
    const f = new FormData();
    if (callbackUrl !== undefined) f.set('callbackUrl', callbackUrl);
    return f;
  };

  it("calls Auth.js signIn('github') with the sanitised callbackUrl as redirectTo", async () => {
    await signInWithGitHub(form('/claim?name=alice'));
    expect(h.signIn).toHaveBeenLastCalledWith('github', { redirectTo: '/claim?name=alice' });
    for (const bad of ['//evil.com', 'https://evil.com', '/\\evil.com', 'javascript:alert(1)', undefined]) {
      await signInWithGitHub(form(bad));
      expect(h.signIn, String(bad)).toHaveBeenLastCalledWith('github', { redirectTo: '/pods' });
    }
  });

  it("GitLab: signIn('gitlab') only while it is turned on; otherwise back to /signin", async () => {
    vi.stubEnv('AUTH_GITLAB_ID', 'gl-id');
    vi.stubEnv('AUTH_GITLAB_SECRET', 'gl-secret');
    await signInWithGitLab(form('/claim?name=alice'));
    expect(h.signIn).toHaveBeenLastCalledWith('gitlab', { redirectTo: '/claim?name=alice' });
    h.signIn.mockClear();
    vi.stubEnv('AUTH_GITLAB_SECRET', '');
    await expect(signInWithGitLab(form('/claim?name=alice'))).rejects.toThrow('REDIRECT /signin?callbackUrl=%2Fclaim%3Fname%3Dalice');
    expect(h.signIn).not.toHaveBeenCalled();
  });

  it('is a server action module', () => {
    expect(readFileSync('src/app/(slim)/signin/actions.ts', 'utf8').startsWith("'use server';")).toBe(true);
  });
});

describe('/signin layout', () => {
  it('the sign-in column is main#main (the skip link target) with the h1 and the form; the night panel is a named section', async () => {
    const d = await page();
    const main = d.querySelector('main#main')!;
    expect(main.querySelector('h1')?.textContent).toBe('Sign in to Podu');
    expect(main.querySelector('form button[type="submit"]')).not.toBeNull();
    const hero = d.querySelector('section[aria-label="About Podu"]')!;
    expect(hero.querySelector('[role="img"][aria-label="Podu"]')).not.toBeNull();
    expect(hero.querySelector('ul[aria-label="Example pods"]')?.textContent).toContain('alice-portfolio.vercel.app');
    expect(hero.querySelector('h1')).toBeNull();
  });

  it('no header, no navigation, and no link to the www home or "how it works"', async () => {
    const d = await page();
    expect(d.querySelector('header')).toBeNull();
    expect(d.querySelectorAll('nav')).toHaveLength(0);
    const hrefs = [...d.querySelectorAll('a')].map((a) => a.getAttribute('href'));
    expect(hrefs).not.toContain('https://www.podu.dev/');
    expect(hrefs.filter((x) => x?.startsWith('https://www.podu.dev'))).toEqual([
      'https://www.podu.dev/terms',
      'https://www.podu.dev/rules',
      'https://www.podu.dev/privacy',
    ]);
  });

  it('the example arrow reads "points to" for screen readers', async () => {
    const d = await page();
    expect(d.querySelector('ul[aria-label="Example pods"] li')?.textContent).toContain('alice.podu.devpoints toalice-portfolio.vercel.app');
  });
});

describe('/signin layout', () => {
  it('touch targets: the button and every link at least 44px tall', () => {
    const css = readFileSync('src/app/(slim)/signin/signin.module.css', 'utf8');
    expect(css).toMatch(/\.github \{[^}]*min-height: 52px/);
    // Exactly 44px at any line height: the padding is (44px - 1lh) / 2 above and below (the kit measured 43px with 11px).
    expect(css).toMatch(/\.links a \{[^}]*padding-block: calc\(\(44px - 1lh\) \/ 2\)/);
  });
});
