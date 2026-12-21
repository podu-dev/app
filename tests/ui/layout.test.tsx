import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

vi.mock('@/app/fonts', () => ({ display: { variable: 'd' }, body: { variable: 'b' }, mono: { variable: 'm' } }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

/** The root layout module as a build with the current environment computes it (the layout is static). */
const layout = async () => {
  vi.resetModules();
  return import('@/app/layout');
};

describe('root layout metadata', () => {
  it('every page is noindex; titles read "<page> · Podu"', async () => {
    const { metadata } = await layout();
    expect(metadata.robots).toEqual({ index: false, follow: false });
    expect(metadata.title).toMatchObject({ template: '%s · Podu' });
  });

  it('relative canonicals resolve on the dashboard origin (AUTH_URL), whatever PUBLIC_SITE_URL says', async () => {
    vi.stubEnv('AUTH_URL', 'https://dash.podu.dev');
    vi.stubEnv('PUBLIC_SITE_URL', 'https://www.podu.dev');
    expect(String((await layout()).metadata.metadataBase)).toBe('https://dash.podu.dev/');
  });
});

describe('root layout chrome', () => {
  it('only the skip link: each route group (which also draws the announcements) brings its own header and main#main; no public footer', async () => {
    vi.stubEnv('PRELAUNCH', '');
    const { default: RootLayout } = await layout();
    const d = new DOMParser().parseFromString(renderToStaticMarkup(<RootLayout>page</RootLayout>), 'text/html');
    expect([...d.querySelectorAll('a')].map((a) => [a.getAttribute('href'), a.textContent])).toEqual([['#main', 'Skip to content']]);
    expect(d.querySelector('header')).toBeNull();
    expect(d.querySelector('main')).toBeNull();
    expect(d.querySelector('footer')).toBeNull();
    expect(d.querySelectorAll('nav')).toHaveLength(0);
  });
});
