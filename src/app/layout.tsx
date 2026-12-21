import type { Metadata, Viewport } from 'next';
import { display, body, mono } from './fonts';
import { dashOrigin } from '@/lib/origins';
import { SITE_DESCRIPTION, SITE_TITLE, pageMetadata } from '@/lib/seo';
import './globals.css';

/**
 * Read at build time (the layout is static). This app is the signed-in dashboard: every page is noindex, and
 * relative canonicals resolve on the dashboard origin (AUTH_URL). Titles read "Sign in · Podu", "My Pods · Podu".
 */
export const metadata: Metadata = {
  metadataBase: new URL(dashOrigin()),
  title: { default: SITE_TITLE, template: '%s · Podu' },
  description: SITE_DESCRIPTION,
  ...pageMetadata({ path: '/' }),
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#F6F8F4' },
    { media: '(prefers-color-scheme: dark)', color: '#0C1511' },
  ],
};

/**
 * Every page: the skip link, then the page's own chrome from its route group: (dash) the signed-in chrome, (slim) the
 * wordmark only. Each route group's layout draws the announcement bar and popup for its viewer above its chrome, and
 * provides main#main; the 404 brings its own. This layout reads neither the session nor the announcements.
 */
export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en" className={`${display.variable} ${body.variable} ${mono.variable}`}>
      <body>
        <a href="#main" className="skip-link">
          Skip to content
        </a>
        {children}
      </body>
    </html>
  );
}
