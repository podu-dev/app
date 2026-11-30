import { describe, expect, it } from 'vitest';
import { OG_IMAGE, SITE_TITLE, pageMetadata } from '@/lib/seo';

describe('pageMetadata', () => {
  it('home: canonical / and a full openGraph block with the site title', () => {
    const m = pageMetadata({ path: '/' });
    expect(m.title).toBeUndefined();
    expect(m.alternates).toEqual({ canonical: '/' });
    expect(m.openGraph).toMatchObject({
      type: 'website',
      siteName: 'Podu',
      locale: 'en_GB',
      title: SITE_TITLE,
      url: '/',
      images: [OG_IMAGE],
    });
    expect(typeof m.openGraph?.description).toBe('string');
  });

  it('home: the twitter card keeps the site title and the short home copy', () => {
    const m = pageMetadata({ path: '/' });
    expect(m.twitter).toEqual({
      card: 'summary_large_image',
      title: SITE_TITLE,
      description: 'Point yourname.podu.dev at any host. Free forever.',
      images: [{ url: OG_IMAGE.url, alt: OG_IMAGE.alt }],
    });
  });

  it('a page: its own title, description, canonical and openGraph url', () => {
    const m = pageMetadata({ path: '/guides', title: 'Host guides', description: 'Point your pod at any host.' });
    expect(m.title).toBe('Host guides');
    expect(m.description).toBe('Point your pod at any host.');
    expect(m.alternates).toEqual({ canonical: '/guides' });
    expect(m.openGraph).toMatchObject({
      siteName: 'Podu',
      type: 'website',
      locale: 'en_GB',
      title: 'Host guides · Podu',
      description: 'Point your pod at any host.',
      url: '/guides',
      images: [OG_IMAGE],
    });
  });

  it("a page: its own twitter title and description, not the home page's", () => {
    const m = pageMetadata({ path: '/rules', title: 'Rules', description: 'What you can host on a pod.' });
    expect(m.twitter).toEqual({
      card: 'summary_large_image',
      title: 'Rules · Podu',
      description: 'What you can host on a pod.',
      images: [{ url: OG_IMAGE.url, alt: OG_IMAGE.alt }],
    });
  });

  it('the share image is a file that is served (public/ or the app folder)', async () => {
    const { existsSync } = await import('node:fs');
    expect(existsSync(`public${OG_IMAGE.url}`)).toBe(true);
    expect(existsSync('src/app/opengraph-image.png')).toBe(true);
  });
});
