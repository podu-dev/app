/**
 * The dashboard URL map, row by row.
 * Middleware rows run the real middleware on NextRequests; page rows render the server components with a mocked
 * session (the server-side gate, which holds even when the middleware's cookie check is bypassed).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const h = vi.hoisted(() => ({
  session: null as null | { user: { id: number; login: string } },
  getDeps: vi.fn(() => ({})),
  pods: [] as Record<string, unknown>[],
}));

class Redirect extends Error {
  constructor(
    readonly url: string,
    readonly status: number,
  ) {
    super(`REDIRECT ${status} ${url}`);
  }
}
class NotFound extends Error {}

vi.mock('@/auth', () => ({ auth: async () => (await import('./helpers/session')).withSignIn(h.session), signIn: vi.fn() }));
vi.mock('@/lib/deps', () => ({ getDeps: h.getDeps }));
vi.mock('@/lib/auth/signin-notice', () => ({ readSignInNotice: async () => null }));
// The admins table, as a fake: the one admin is the GitHub account 358122440 of user 358122440.
vi.mock('@/lib/admin/guard', async (orig) => ({
  ...(await orig<typeof import('@/lib/admin/guard')>()),
  isAdminUser: async (_db: unknown, u: { id: number; provider: string; providerAccountId: string } | null) =>
    !!u && u.id === 358122440 && u.provider === 'github' && u.providerAccountId === '358122440',
}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Redirect(url, 307);
  },
  permanentRedirect: (url: string) => {
    throw new Redirect(url, 308);
  },
  notFound: () => {
    throw new NotFound('NEXT_NOT_FOUND');
  },
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/',
}));
vi.mock('@/lib/pods/queries', async (orig) => ({
  ...(await orig<typeof import('@/lib/pods/queries')>()),
  listMyPods: vi.fn(async () => h.pods),
}));
// The pod page's loader: the owner's pod by name from h.pods (null for anyone else's, like the real one).
vi.mock('@/lib/pods/detail', () => ({
  getMyPodDetail: vi.fn(async (_d: unknown, _u: unknown, name: string) => {
    const pod = h.pods.find((p) => p.name === name);
    return pod ? { pod, records: [], ttlSeconds: 300, mx: [], ns: [], activity: [], publicPod: null, publicRecord: null } : null;
  }),
}));
vi.mock('@/lib/pods/service', async (orig) => ({ ...(await orig<typeof import('@/lib/pods/service')>()), podLimitFor: vi.fn(async () => 5), podLimitInfo: vi.fn(async () => ({ limit: 5, personal: false })) }));
vi.mock('@/lib/dash/counts', async (orig) => ({ ...(await orig<typeof import('@/lib/dash/counts')>()), userChromeCounts: vi.fn(async () => ({ pods: 1, openRequests: 0 })) }));
vi.mock('@/lib/requests/ns', async (orig) => ({ ...(await orig<typeof import('@/lib/requests/ns')>()), listMyNsRequests: vi.fn(async () => []) }));
vi.mock('@/lib/requests/mx', async (orig) => ({ ...(await orig<typeof import('@/lib/requests/mx')>()), listMyMxRequests: vi.fn(async () => []) }));
vi.mock('@/lib/requests/names', async (orig) => ({ ...(await orig<typeof import('@/lib/requests/names')>()), listMyNameRequests: vi.fn(async () => []) }));
vi.mock('@/lib/account/delete', async (orig) => ({ ...(await orig<typeof import('@/lib/account/delete')>()), accountStatus: vi.fn(async () => ({ banned: false })) }));
vi.mock('@/lib/account/profile', () => ({
  accountProfile: vi.fn(async (_d: unknown, id: number) => ({
    id, login: 'alice', email: null, githubSince: '2020-01-01T00:00:00.000Z', memberSince: '2026-11-01T00:00:00.000Z', lastSignIn: null,
    banned: false, notifyHealth: true, providers: [{ provider: 'github', login: 'alice' }], limit: 5, personalLimit: false,
  })),
}));
vi.mock('@/lib/admin/reserved', async (orig) => ({ ...(await orig<typeof import('@/lib/admin/reserved')>()), listOverrides: vi.fn(async () => []) }));
vi.mock('@/lib/recaptcha-client', () => ({ preloadRecaptcha: vi.fn(), getV3Token: vi.fn(), renderV2: vi.fn() }));
vi.mock('next-auth/react', () => ({ signIn: vi.fn(), signOut: vi.fn() }));

import { config, middleware } from '@/middleware';
import { requireAdminPage, requireUser } from '@/lib/auth/require';
import PodsPage from '@/app/(dash)/pods/(list)/page';
import PodPage from '@/app/(dash)/pods/[name]/page';
import ClaimPage from '@/app/(dash)/claim/page';
import RequestsPage from '@/app/(dash)/requests/page';
import NewRequestPage from '@/app/(dash)/requests/new/page';
import AccountPage from '@/app/(dash)/account/page';
import AdminReservedPage from '@/app/(dash)/admin/reserved/page';
import SignInPage from '@/app/(slim)/signin/page';
import ReportPage from '@/app/(slim)/report/page';
import NotFoundPage from '@/app/not-found';
import robots from '@/app/robots';
import * as unknownApi from '@/app/api/[...rest]/route';
import nextConfig from '../next.config';

const DASH = 'https://dash.podu.dev';
const WWW = 'https://www.podu.dev';
const ADMIN_ID = 358122440;
const USER = { user: { id: 9, login: 'octo' } };
const ADMIN = { user: { id: ADMIN_ID, login: 'podu-bot' } };

const req = (path: string, cookie?: string) => new NextRequest(`${DASH}${path}`, { headers: cookie ? { cookie } : {} });
const COOKIE = '__Secure-authjs.session-token=x';
const passesThrough = (r: Response) => r.headers.get('x-middleware-next') === '1' && !r.headers.get('location');

/** What the server component does: 200 (renders), a redirect, or a 404. */
async function outcome(run: () => Promise<unknown>): Promise<{ status: number; location?: string }> {
  try {
    await run();
    return { status: 200 };
  } catch (e) {
    if (e instanceof Redirect) return { status: e.status, location: e.url };
    if (e instanceof NotFound) return { status: 404 };
    throw e;
  }
}

/** Whether Next's matcher list would run the middleware for `path` (the patterns used here: exact or `/x/:path*`). */
const matched = (path: string) =>
  config.matcher.some((m) => m === path || (m.endsWith('/:path*') && (path === m.slice(0, -7) || path.startsWith(m.slice(0, -6)))));

beforeEach(() => {
  h.session = null;
  h.pods = [];
});
afterEach(() => {
  delete process.env.PUBLIC_SITE_URL;
});

describe('URL map: / ', () => {
  it('signed out: 307 /signin, no-store', () => {
    const r = middleware(req('/'));
    expect(r.status).toBe(307);
    expect(r.headers.get('location')).toBe(`${DASH}/signin`);
    expect(r.headers.get('cache-control')).toBe('no-store');
    // Other cookies don't count as a session.
    expect(middleware(req('/', 'authjs.csrf-token=a; authjs.session-tokenx=b')).headers.get('location')).toBe(`${DASH}/signin`);
  });

  it('signed in (session cookie, plain, __Secure- or chunked): 307 /pods, no-store', () => {
    for (const cookie of ['authjs.session-token=x', COOKIE, '__Secure-authjs.session-token.0=x; __Secure-authjs.session-token.1=y']) {
      const r = middleware(req('/', cookie));
      expect(r.status, cookie).toBe(307);
      expect(r.headers.get('location')).toBe(`${DASH}/pods`);
      expect(r.headers.get('cache-control')).toBe('no-store');
    }
  });
});

describe('URL map: old public paths → www, 307, same path + query, no-store', () => {
  const OLD = ['/faq', '/rules', '/guides', '/guides/vercel', '/guides/https', '/privacy', '/terms', '/acceptable-use', '/abuse', '/security', '/lookup', '/sitemap.xml'];

  it('signed out and signed in alike', () => {
    for (const cookie of [undefined, COOKIE]) {
      for (const p of OLD) {
        const r = middleware(req(p, cookie));
        expect(r.status, p).toBe(307);
        expect(r.headers.get('location'), p).toBe(`${WWW}${p}`);
        expect(r.headers.get('cache-control'), p).toBe('no-store');
      }
    }
  });

  it('keeps the query', () => {
    expect(middleware(req('/lookup?name=alice&x=1')).headers.get('location')).toBe(`${WWW}/lookup?name=alice&x=1`);
    expect(middleware(req('/abuse?pod=alice')).headers.get('location')).toBe(`${WWW}/abuse?pod=alice`);
  });

  it('goes to PUBLIC_SITE_URL when set (a trailing slash gives no double slash)', () => {
    process.env.PUBLIC_SITE_URL = 'https://staging.example.dev/';
    expect(middleware(req('/faq')).headers.get('location')).toBe('https://staging.example.dev/faq');
  });

  it('an invalid PUBLIC_SITE_URL fails loudly instead of half-applying', () => {
    process.env.PUBLIC_SITE_URL = 'http://www.podu.dev/path';
    expect(() => middleware(req('/faq'))).toThrow(/PUBLIC_SITE_URL/);
  });

  it('look-alike paths are not old public paths', () => {
    for (const p of ['/faqs', '/guidesx', '/rules2']) expect(matched(p), p).toBe(false);
  });
});

describe('URL map: dashboard pages, middleware fast path', () => {
  const PAGES = ['/pods', '/pods/alice', '/claim', '/claim?name=x', '/requests', '/requests/new', '/account', '/admin', '/admin/users?q=octo'];

  it('signed out (no session cookie): 307 /signin?callbackUrl=<path+query>, no-store', () => {
    for (const p of PAGES) {
      const r = middleware(req(p));
      expect(r.status, p).toBe(307);
      expect(r.headers.get('location'), p).toBe(`${DASH}/signin?callbackUrl=${encodeURIComponent(p)}`);
      expect(r.headers.get('cache-control'), p).toBe('no-store');
    }
  });

  it('with a session cookie: passes through to the page (which checks the session itself)', () => {
    for (const p of PAGES) expect(passesThrough(middleware(req(p, COOKIE))), p).toBe(true);
  });

  it('the matcher covers each dashboard page', () => {
    for (const p of ['/pods', '/pods/alice', '/claim', '/requests', '/requests/new', '/account', '/admin', '/admin/mx']) expect(matched(p), p).toBe(true);
  });
});

describe('URL map: /admin after a cross-site arrival (Strict admin cookie): reload once from the same origin', () => {
  const nav = (path: string, opts: { site?: string; cookie?: string; method?: string } = {}) => {
    const headers: Record<string, string> = {};
    if (opts.cookie) headers.cookie = opts.cookie;
    if (opts.site !== undefined) headers['sec-fetch-site'] = opts.site;
    return new NextRequest(`${DASH}${path}`, { method: opts.method ?? 'GET', headers });
  };

  it('cross-site GET with a session cookie: 200 HTML, meta refresh to the same URL, a relative Continue link, no-store', async () => {
    const r = middleware(nav('/admin/mail?result=connected', { site: 'cross-site', cookie: COOKIE }));
    expect(r.status).toBe(200);
    expect(r.headers.get('location')).toBeNull();
    expect(r.headers.get('x-middleware-next')).toBeNull();
    expect(r.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(r.headers.get('cache-control')).toBe('no-store');
    const html = await r.text();
    expect(html).toContain('<meta http-equiv="refresh" content="0">');
    expect(html).toContain('<a href="/admin/mail?result=connected">Continue</a>');
    expect(html).not.toMatch(/<script|style=|admin session|dash\.podu\.dev/i);
    expect(html).not.toMatch(/<title>[^<]*admin/i);
  });

  it('the same for /admin itself and for HEAD', () => {
    expect(middleware(nav('/admin', { site: 'cross-site', cookie: COOKIE })).status).toBe(200);
    const head = middleware(nav('/admin/users', { site: 'cross-site', cookie: COOKIE, method: 'HEAD' }));
    expect(head.status).toBe(200);
    expect(head.headers.get('cache-control')).toBe('no-store');
  });

  it('escapes the path and query in the link', async () => {
    const html = await middleware(nav(`/admin/users?q=${'"<>'}&x='1'`, { site: 'cross-site', cookie: COOKIE })).text();
    const href = /<a href="([^"]*)">Continue<\/a>/.exec(html)?.[1];
    expect(href).toBeDefined();
    expect(href).not.toMatch(/[<>"']/);
    expect(href).toContain('&amp;x=');
    expect(href).not.toMatch(/&(?!amp;|quot;|lt;|gt;|#39;)/);
    expect(href!.startsWith('/admin/users?q=')).toBe(true);
  });

  it('same-origin, same-site, none or no Sec-Fetch-Site: passes through as before', () => {
    for (const site of ['same-origin', 'same-site', 'none', undefined, 'Cross-Site', '']) {
      expect(passesThrough(middleware(nav('/admin/mail?result=connected', { site, cookie: COOKIE }))), String(site)).toBe(true);
    }
  });

  it('cross-site POST to /admin: passes through', () => {
    expect(passesThrough(middleware(nav('/admin/mail', { site: 'cross-site', cookie: COOKIE, method: 'POST' })))).toBe(true);
  });

  it('cross-site GET to other dashboard pages and look-alikes: passes through (their cookies are Lax)', () => {
    for (const p of ['/pods', '/pods/alice', '/claim', '/requests', '/account', '/adminx']) {
      expect(passesThrough(middleware(nav(p, { site: 'cross-site', cookie: COOKIE }))), p).toBe(true);
    }
  });

  it('cross-site GET to /admin without a session cookie: the usual 307 to /signin', () => {
    const r = middleware(nav('/admin/mail?result=connected', { site: 'cross-site' }));
    expect(r.status).toBe(307);
    expect(r.headers.get('location')).toBe(`${DASH}/signin?callbackUrl=${encodeURIComponent('/admin/mail?result=connected')}`);
    expect(r.headers.get('cache-control')).toBe('no-store');
  });
});

describe('URL map: public on dash (middleware never runs)', () => {
  it('/signin, /report, API, security.txt, icons, manifest, robots', () => {
    for (const p of [
      '/signin',
      '/report',
      '/api/auth/signin/github',
      '/api/auth/callback/github',
      '/api/health',
      '/api/check',
      '/api/lookup',
      '/api/cron/sync',
      '/api/cron/tick',
      '/api/pods',
      '/.well-known/security.txt',
      '/icon.svg',
      '/icon.png',
      '/apple-icon.png',
      '/manifest.webmanifest',
      '/robots.txt',
      '/podu-social-card.png',
      '/_next/static/x.js',
    ]) {
      expect(matched(p), p).toBe(false);
    }
  });
});

describe('URL map: server-side gate (requireUser / requireAdminPage)', () => {
  it('signed out: 307 /signin?callbackUrl=<path+query>', async () => {
    expect(await outcome(() => requireUser('/claim?name=x'))).toEqual({ status: 307, location: '/signin?callbackUrl=%2Fclaim%3Fname%3Dx' });
    expect(await outcome(() => requireAdminPage('/admin/mx'))).toEqual({ status: 307, location: '/signin?callbackUrl=%2Fadmin%2Fmx' });
  });

  it('signed in: the user; admin pages 404 for a non-admin, 200 for an admin', async () => {
    h.session = USER;
    expect(await requireUser('/pods')).toEqual({ id: 9, login: 'octo', provider: 'github', providerAccountId: '9' });
    expect(await outcome(() => requireAdminPage('/admin'))).toEqual({ status: 404 });
    h.session = ADMIN;
    expect(await outcome(() => requireAdminPage('/admin'))).toEqual({ status: 200 });
  });

  it('a session without a numeric id counts as signed out', async () => {
    h.session = { user: { id: 'x' as unknown as number, login: 'octo' } };
    expect((await outcome(() => requireUser('/pods'))).status).toBe(307);
  });
});

/** A pod as listMyPods returns it (only what the pages read). */
const ALICE_POD = {
  name: 'alice',
  host: 'vercel',
  status: 'active',
  state: { key: 'live', label: 'Live', tone: 'ok' },
  records: { '@': { CNAME: 'alice.vercel.app' } },
  txt: [],
  reservedUntil: null,
  createdAt: '2026-11-01T10:00:00.000Z',
  brokenSince: null,
  dnsError: null,
  sharedTxt: [],
  lastCheck: null,
};
const sp = (v: Record<string, string | string[]> = {}) => ({ searchParams: Promise.resolve(v) });
const pod = (name: string) => ({ params: Promise.resolve({ name }) });

/** Each dashboard page, called the way Next.js calls it, with the path + query it was asked for. */
const DASH_PAGES: [string, () => Promise<unknown>][] = [
  ['/pods', () => PodsPage(sp())],
  ['/pods?status=live&sort=name', () => PodsPage(sp({ status: 'live', sort: 'name' }))],
  ['/pods/alice', () => PodPage(pod('alice'))],
  ['/claim', () => ClaimPage(sp())],
  ['/claim?name=x', () => ClaimPage(sp({ name: 'x' }))],
  ['/requests', () => RequestsPage(sp())],
  ['/requests?status=open&type=mx', () => RequestsPage(sp({ status: 'open', type: 'mx' }))],
  ['/requests/new', () => NewRequestPage(sp())],
  ['/account', () => AccountPage()],
];

describe('URL map: dashboard pages, server side', () => {
  it.each(DASH_PAGES)('%s signed out: 307 /signin?callbackUrl=<path+query>', async (path, load) => {
    expect(await outcome(load)).toEqual({ status: 307, location: `/signin?callbackUrl=${encodeURIComponent(path)}` });
  });

  it.each(DASH_PAGES)('%s signed in: 200', async (_path, load) => {
    h.session = USER;
    h.pods = [ALICE_POD];
    expect(await outcome(load)).toEqual({ status: 200 });
  });

  it("/pods/<someone else's> and /pods/<no such pod>: 404 (never 403)", async () => {
    h.session = USER;
    h.pods = [ALICE_POD];
    expect(await outcome(() => PodPage(pod('bob')))).toEqual({ status: 404 });
    expect(await outcome(() => PodPage(pod('not a pod')))).toEqual({ status: 404 });
  });

  it('/pods/<Upper case>: 308 to the lower-case URL', async () => {
    h.session = USER;
    h.pods = [ALICE_POD];
    expect(await outcome(() => PodPage(pod('Alice')))).toEqual({ status: 308, location: '/pods/alice' });
  });

  it('/admin/*: signed out 307 sign-in; non-admin 404; admin 200', async () => {
    expect(await outcome(() => AdminReservedPage({ searchParams: Promise.resolve({}) }))).toEqual({ status: 307, location: '/signin?callbackUrl=%2Fadmin%2Freserved' });
    h.session = USER;
    expect(await outcome(() => AdminReservedPage({ searchParams: Promise.resolve({}) }))).toEqual({ status: 404 });
    h.session = ADMIN;
    expect(await outcome(() => AdminReservedPage({ searchParams: Promise.resolve({}) }))).toEqual({ status: 200 });
  });
});

describe('URL map: /signin, /report, 404', () => {
  it('/signin: 200 signed out; signed in 307 to the sanitised callbackUrl or /pods', async () => {
    expect(await outcome(() => SignInPage(sp({ callbackUrl: '/claim?name=x' })))).toEqual({ status: 200 });
    h.session = USER;
    expect(await outcome(() => SignInPage(sp({ callbackUrl: '/claim?name=x' })))).toEqual({ status: 307, location: '/claim?name=x' });
    expect(await outcome(() => SignInPage(sp({ callbackUrl: 'https://evil.com' })))).toEqual({ status: 307, location: '/pods' });
    expect(await outcome(() => SignInPage(sp()))).toEqual({ status: 307, location: '/pods' });
  });

  it('/report: 200 signed out and signed in (public, reCAPTCHA)', async () => {
    expect(await outcome(async () => ReportPage())).toEqual({ status: 200 });
    h.session = USER;
    expect(await outcome(async () => ReportPage())).toEqual({ status: 200 });
  });

  it('unknown paths: the branded 404, "Sign in" signed out, "Go to My Pods" signed in, never www', async () => {
    const { renderToStaticMarkup } = await import('react-dom/server');
    const html = async () => renderToStaticMarkup(await NotFoundPage());
    expect(await html()).toContain('href="/signin"');
    h.session = USER;
    expect(await html()).toContain('href="/pods"');
    expect(await html()).not.toContain('www.podu.dev');
  });

  it('unknown /api/*: JSON 404', async () => {
    const res = await unknownApi.GET();
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Not found.' });
  });

  it('robots.txt disallows everything; every response says X-Robots-Tag noindex', async () => {
    expect(robots()).toEqual({ rules: { userAgent: '*', disallow: '/' } });
    const rules = await nextConfig.headers!();
    expect(Object.fromEntries(rules[0].headers.map((x) => [x.key, x.value]))['X-Robots-Tag']).toBe('noindex, nofollow');
  });
});

describe('URL map: *.vercel.app → 308 dash (host lock, production builds)', () => {
  it('any other host gets a 308 to dash.podu.dev, same path and query', async () => {
    const saved = { VERCEL_ENV: process.env.VERCEL_ENV, AUTH_URL: process.env.AUTH_URL };
    process.env.VERCEL_ENV = 'production';
    process.env.AUTH_URL = 'https://dash.podu.dev';
    try {
      expect(await nextConfig.redirects!()).toEqual([
        { source: '/:path*', missing: [{ type: 'host', value: 'dash.podu.dev' }], destination: 'https://dash.podu.dev/:path*', permanent: true },
      ]);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });
});

describe('URL map: /pods/<name> answers real 404 and 308 statuses', () => {
  // A loading.tsx above a page wraps it in a streaming Suspense boundary: the 200 header is sent with the skeleton, so a
  // later notFound() or permanentRedirect() can no longer change the status. No loading boundary may sit above the pod
  // page (the My Pods skeleton lives in the (list) route group, which covers /pods only).
  it('has no loading.tsx between the app root and /pods/[name]', async () => {
    const { existsSync } = await import('node:fs');
    const path = await import('node:path');
    const app = path.resolve(__dirname, '../src/app');
    const levels = ['', '(dash)', '(dash)/pods', '(dash)/pods/[name]'];
    for (const dir of levels) expect(existsSync(path.join(app, dir, 'loading.tsx')), `${dir || 'app'}/loading.tsx`).toBe(false);
    // My Pods keeps its skeleton.
    expect(existsSync(path.join(app, '(dash)/pods/(list)/loading.tsx'))).toBe(true);
  });
});
