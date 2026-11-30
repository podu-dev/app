import type { Metadata, Viewport } from 'next';
import { display, body, mono } from './fonts';
import { dashOrigin } from '@/lib/origins';
import { SITE_DESCRIPTION, SITE_TITLE, pageMetadata } from '@/lib/seo';
import './globals.css';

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
