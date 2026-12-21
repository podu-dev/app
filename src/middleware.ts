import { NextResponse, type NextRequest } from 'next/server';
import { signinPath } from '@/lib/auth/callback-url';
import { sessionCookiePattern } from '@/lib/auth/cookies';
import { publicOrigin } from '@/lib/origins';

/**
 * The dashboard's URL map, fast path. This app is the signed-in product on
 * dash.podu.dev; the public pages live on the static site (PUBLIC_SITE_URL, https://www.podu.dev by default).
 *   /   → signed in: 307 /pods. Signed out: 307 /signin.
 *   old public paths (/guides, /guides/*, /faq, /rules, the policies, /abuse, /security, /lookup, /sitemap.xml)
 *       → 307 to the same path and query on the public site. Temporary until launch (www is still the coming-soon
 *         page, and a browser would cache a 308 for good); they become 308 at launch.
 *   dashboard pages (/pods, /claim, /requests, /account, /admin and below) without a session cookie
 *       → 307 /signin?callbackUrl=<path+query>.
 *   /admin and below, GET/HEAD with a session cookie, arriving cross-site (Sec-Fetch-Site: cross-site)
 *       → 200, a tiny page that reloads the same URL once (see sameOriginReload).
 * Every redirect here depends on a cookie or is temporary, so each says Cache-Control: no-store.
 * "Signed in" is only the presence of the Auth.js session cookie: the edge middleware can't decode the session
 * without the database config. This is never the gate: each page checks the session itself (src/lib/auth/require.ts),
 * so a stale or forged cookie only reaches a page that sends it to sign in.
 * Not matched at all: /signin, /report, the 404, /api/*, /.well-known/security.txt, icons, manifest, robots.
 */

/**
 * Whether the request carries an Auth.js session cookie (also a chunked one). Over https only the `__Host-` name counts
 * (src/lib/auth/cookies.ts), so a cookie a pod tossed under another name never looks like a session.
 */
function hasSessionCookie(req: NextRequest): boolean {
  const pattern = sessionCookiePattern();
  return req.cookies.getAll().some((c) => pattern.test(c.name));
}

const OLD_PUBLIC = new Set(['/guides', '/faq', '/rules', '/privacy', '/terms', '/acceptable-use', '/abuse', '/security', '/lookup', '/sitemap.xml']);
const isOldPublic = (path: string) => OLD_PUBLIC.has(path) || path.startsWith('/guides/');

const DASH_PAGES = ['/pods', '/claim', '/requests', '/account', '/admin'];
const isDashPage = (path: string) => DASH_PAGES.some((p) => path === p || path.startsWith(`${p}/`));

function temporary(to: string | URL): NextResponse {
  const res = NextResponse.redirect(to, 307);
  res.headers.set('Cache-Control', 'no-store');
  return res;
}

const isAdminPath = (path: string) => path === '/admin' || path.startsWith('/admin/');

const HTML_ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => HTML_ESCAPES[c]);

/**
 * The admin session cookie is SameSite=Strict, so a top-level GET at the end of a cross-site navigation (a sign-in
 * callback, the Outlook connect callback, a link clicked in webmail) arrives without it and the admin gate answers
 * 404. This page reloads the same URL: a navigation started by a same-origin document is same-site, so the second
 * request carries the Strict cookie and says Sec-Fetch-Site: same-origin (no loop). Everyone signed in gets it, admin
 * or not, and it names nothing, so it reveals nothing. The meta refresh has no URL (it reloads the current one) and
 * the page has no script or style, so the CSP needs no allowance. The link is relative, never built from Host.
 */
function sameOriginReload(pathAndQuery: string): NextResponse {
  const href = escapeHtml(pathAndQuery);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="refresh" content="0"><meta name="robots" content="noindex"><title>Podu</title></head><body><p><a href="${href}">Continue</a></p></body></html>`;
  return new NextResponse(html, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' },
  });
}

export function middleware(req: NextRequest): NextResponse {
  const { pathname, search } = req.nextUrl;
  if (pathname === '/') return temporary(new URL(hasSessionCookie(req) ? '/pods' : '/signin', req.nextUrl));
  if (isOldPublic(pathname)) return temporary(`${publicOrigin()}${pathname}${search}`);
  if (isDashPage(pathname) && !hasSessionCookie(req)) return temporary(new URL(signinPath(`${pathname}${search}`), req.nextUrl));
  if (isAdminPath(pathname) && (req.method === 'GET' || req.method === 'HEAD') && req.headers.get('sec-fetch-site') === 'cross-site') {
    return sameOriginReload(`${pathname}${search}`);
  }
  return NextResponse.next();
}

// Only these paths run the middleware at all (each run is an invocation on the host's quota).
export const config = {
  matcher: [
    '/',
    '/guides',
    '/guides/:path*',
    '/faq',
    '/rules',
    '/privacy',
    '/terms',
    '/acceptable-use',
    '/abuse',
    '/security',
    '/lookup',
    '/sitemap.xml',
    '/pods',
    '/pods/:path*',
    '/claim',
    '/requests',
    '/requests/:path*',
    '/account',
    '/admin',
    '/admin/:path*',
  ],
};
