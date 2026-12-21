import type { NextConfig } from 'next';
import { forcedDashHost, productionEnvProblem } from './src/lib/origins';

// A Vercel production build without the public site or an https dashboard origin would ship a dashboard that sends
// old links nowhere and signs nobody in: stop the build with the reason instead.
const envProblem = productionEnvProblem();
if (envProblem) throw new Error(envProblem);

/**
 * Content-Security-Policy for every route.
 *
 * script-src allows 'unsafe-inline' rather than a per-request nonce. A nonce needs middleware that
 * makes every page render dynamically, which would lose static rendering and CDN caching on Vercel
 * Hobby. Next.js's inline bootstrap scripts need one or the other. The other directives stay
 * strict to keep the risk low: no third-party origins except Google reCAPTCHA (scripts from
 * www.google.com and www.gstatic.com, its widget frames from www.google.com and
 * recaptcha.google.com), no plugins (object-src 'none'), no <base> changes, forms only to this site, GitHub and GitLab sign-in and the Microsoft sign-in of
 * Admin › Email (the sign-in buttons and Connect Outlook post here and are redirected there; browsers apply form-action
 * to that redirect, so without the provider's origin a sign-in posted before hydration is blocked), and no framing.
 * Revisit if Next.js supports nonces on statically rendered pages.
 *
 * img-src is self and data: only. The account button shows initials, not the GitHub avatar:
 * loading avatars would send every visitor's IP address to GitHub.
 *
 * frame-src also lists https://recaptcha.google.com: Google's documented reCAPTCHA CSP allows
 * frames from https://recaptcha.google.com/recaptcha/ as well as www.google.com, so both hosts are allowed.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://www.google.com https://www.gstatic.com",
  'frame-src https://www.google.com https://recaptcha.google.com',
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self' https://github.com https://gitlab.com https://login.microsoftonline.com",
  "frame-ancestors 'none'",
].join('; ');

const SECURITY_HEADERS = [
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  { key: 'Content-Security-Policy', value: CSP },
  // A window this site opens, or that opens it, from another origin gets no handle on it. Nothing here needs one:
  // GitHub sign-in and Connect Outlook are same-window redirects, reCAPTCHA is a script and iframes (no popup).
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
];

const nextConfig: NextConfig = {
  /**
   * Next.js 15.5 streams metadata on dynamic routes (/claim, /signin): description, canonical,
   * Open Graph and Twitter tags arrive after </head> unless the user agent matches this pattern.
   * Lighthouse and some crawlers only read <head>, so match every user agent. Trade-off: dynamic
   * pages resolve their metadata before sending the first byte (no streamed metadata). Static
   * pages (/report) are unaffected; their metadata is in <head> at build time.
   */
  htmlLimitedBots: /.*/,
  /**
   * This app is the signed-in dashboard: every response also says noindex, so nothing on it is indexed even if a
   * crawler ignores robots.txt (which disallows everything).
   */
  async headers() {
    return [{ source: '/:path*', headers: [...SECURITY_HEADERS, { key: 'X-Robots-Tag', value: 'noindex, nofollow' }] }];
  },
  /**
   * Production answers only on the dashboard host (AUTH_URL, e.g. dash.podu.dev): any other host, such as the
   * project's *.vercel.app names, gets a 308 to the same path and query there. Sign-in cookies and the OAuth callback
   * only work on that host anyway. Previews and local runs are not forced (see forcedDashHost).
   */
  async redirects() {
    const host = forcedDashHost();
    if (!host) return [];
    return [{ source: '/:path*', missing: [{ type: 'host', value: host }], destination: `https://${host}/:path*`, permanent: true }];
  },
};

export default nextConfig;
