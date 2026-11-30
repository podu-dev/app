import { describe, it, expect, afterEach } from 'vitest';
import { DEV_DASH_ORIGIN, dashOrigin, dashUrl, parseOrigin, publicOrigin, publicSiteUrl } from '@/lib/origins';

afterEach(() => {
  delete process.env.PUBLIC_SITE_URL;
  delete process.env.AUTH_URL;
});

describe('parseOrigin', () => {
  it('accepts a bare https origin (optional trailing slash and port)', () => {
    expect(parseOrigin('https://www.podu.dev')).toBe('https://www.podu.dev');
    expect(parseOrigin('https://www.podu.dev/')).toBe('https://www.podu.dev');
    expect(parseOrigin('https://WWW.Podu.dev:8443')).toBe('https://www.podu.dev:8443');
  });
  it('refuses paths, queries, hashes, user info, other schemes and spaces', () => {
    for (const v of ['https://www.podu.dev/x', 'https://www.podu.dev?x', 'https://www.podu.dev#x', 'https://u:p@www.podu.dev', 'ftp://www.podu.dev', 'www.podu.dev', ' https://www.podu.dev', 'javascript:alert(1)', 'http://www.podu.dev']) {
      expect(parseOrigin(v, false), v).toBeNull();
    }
  });
  it('http://localhost only outside production', () => {
    expect(parseOrigin('http://localhost:3001', false)).toBe('http://localhost:3001');
    expect(parseOrigin('http://localhost:3001', true)).toBeNull();
  });
});

describe('publicSiteUrl / publicOrigin / dashOrigin', () => {
  it('PUBLIC_SITE_URL unset or empty: the public site is the canonical www host', () => {
    expect(publicSiteUrl()).toBeNull();
    process.env.PUBLIC_SITE_URL = '';
    expect(publicSiteUrl()).toBeNull();
    expect(publicOrigin()).toBe('https://www.podu.dev');
  });
  it('PUBLIC_SITE_URL set: the public site is that origin', () => {
    process.env.PUBLIC_SITE_URL = 'https://staging.example.dev/';
    expect(publicSiteUrl()).toBe('https://staging.example.dev');
    expect(publicOrigin()).toBe('https://staging.example.dev');
  });
  it('the dashboard is always the AUTH_URL origin, whatever PUBLIC_SITE_URL says; localhost when unset', () => {
    expect(dashOrigin()).toBe(DEV_DASH_ORIGIN);
    expect(DEV_DASH_ORIGIN).toBe('http://localhost:3000');
    process.env.AUTH_URL = 'https://dash.podu.dev/api/auth';
    expect(dashUrl('/admin')).toBe('https://dash.podu.dev/admin');
    process.env.PUBLIC_SITE_URL = 'https://www.podu.dev';
    expect(dashUrl('/pods')).toBe('https://dash.podu.dev/pods');
    process.env.AUTH_URL = 'not a url';
    expect(dashOrigin()).toBe(DEV_DASH_ORIGIN);
  });
  it('an invalid value throws, without guessing', () => {
    process.env.PUBLIC_SITE_URL = 'www.podu.dev';
    expect(() => publicSiteUrl()).toThrow(/PUBLIC_SITE_URL must be an https origin/);
  });
});
