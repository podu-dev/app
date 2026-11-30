import { NextResponse, type NextRequest } from 'next/server';
import { signinPath } from '@/lib/auth/callback-url';
import { sessionCookiePattern } from '@/lib/auth/cookies';
import { publicOrigin } from '@/lib/origins';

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
