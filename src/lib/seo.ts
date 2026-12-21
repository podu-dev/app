import type { Metadata } from 'next';

export const SITE_NAME = 'Podu';
export { SITE_URL } from './origins';
export const SITE_TITLE = 'Podu: free .dev subdomains for developers';
export const SITE_DESCRIPTION =
  'Get a free subdomain like yourname.podu.dev and point it at Vercel, Netlify, GitHub Pages, Render, Cloudflare Pages or your own server. Free forever, HTTPS-only .dev.';
export const SITE_SHARE_DESCRIPTION =
  'Point yourname.podu.dev at Vercel, Netlify, GitHub Pages, Render, Cloudflare Pages or your own server. Free forever.';
export const SITE_TWITTER_DESCRIPTION = 'Point yourname.podu.dev at any host. Free forever.';
/**
 * The share card (podu-social-card.png), served from public/. Every page sets it through pageMetadata,
 * which overrides the identical src/app/opengraph-image.png file convention (kept as the fallback for any
 * segment that sets no openGraph images).
 */
export const OG_IMAGE = {
  url: '/podu-social-card.png',
  width: 1200,
  height: 630,
  alt: 'Podu: your pod on the internet. yourname.podu.dev',
};

type PageMeta = { path: string; title?: string; description?: string };

/**
 * Per-page metadata. A page's openGraph replaces the layout's whole block, so this repeats
 * siteName, type, locale and images, and sets the page's own canonical and og:url. The twitter card is set
 * per page too, so pages don't share the home page's twitter copy. The canonical / og:url is the path, resolved against
 * the layout's metadataBase (the dashboard origin); the dashboard is noindex, so it only labels the page.
 * Leave `title` out to keep the layout's default (the home page).
 */
export function pageMetadata({ path, title, description }: PageMeta): Metadata {
  const shareTitle = title ? `${title} · ${SITE_NAME}` : SITE_TITLE;
  const url = path;
  return {
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
    alternates: { canonical: url },
    openGraph: {
      type: 'website',
      siteName: SITE_NAME,
      locale: 'en_GB',
      title: shareTitle,
      description: description ?? SITE_SHARE_DESCRIPTION,
      url,
      images: [OG_IMAGE],
    },
    twitter: {
      card: 'summary_large_image',
      title: shareTitle,
      description: description ?? SITE_TWITTER_DESCRIPTION,
      images: [{ url: OG_IMAGE.url, alt: OG_IMAGE.alt }],
    },
  };
}
