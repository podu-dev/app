import type { NextConfig } from 'next';
import { forcedDashHost, productionEnvProblem } from './src/lib/origins';

const envProblem = productionEnvProblem();
if (envProblem) throw new Error(envProblem);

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
  { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
];

const nextConfig: NextConfig = {
  htmlLimitedBots: /.*/,
  async headers() {
    return [{ source: '/:path*', headers: [...SECURITY_HEADERS, { key: 'X-Robots-Tag', value: 'noindex, nofollow' }] }];
  },
  async redirects() {
    const host = forcedDashHost();
    if (!host) return [];
    return [{ source: '/:path*', missing: [{ type: 'host', value: host }], destination: `https://${host}/:path*`, permanent: true }];
  },
};

export default nextConfig;
