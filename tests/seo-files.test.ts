import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import robots from '@/app/robots';
import manifest from '@/app/manifest';

describe('sitemap', () => {
  it('the dashboard has none (the public site lists its pages)', () => {
    expect(existsSync('src/app/sitemap.ts')).toBe(false);
  });
});

describe('robots', () => {
  it('disallows everything on the dashboard and names no sitemap', () => {
    expect(robots()).toEqual({ rules: { userAgent: '*', disallow: '/' } });
  });
});

describe('manifest', () => {
  it('names Podu, uses the brand tokens and the app icons', () => {
    const m = manifest();
    expect(m.name).toBe('Podu');
    expect(m.short_name).toBe('Podu');
    expect(m.start_url).toBe('/');
    expect(m.display).toBe('browser');
    expect(m.background_color).toBe('#F6F8F4');
    expect(m.theme_color).toBe('#F6F8F4');
    const srcs = (m.icons ?? []).map((i) => i.src);
    expect(srcs).toEqual(['/icon.svg', '/icon.png', '/apple-icon.png']);
  });
});
