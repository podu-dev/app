/**
 * The real admin cookie module (every other test reads the jar instead): names, attributes and what goes on the wire.
 * Next's request cookies are stood in for by Next's own cookie classes, so the Set-Cookie lines are the real ones.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RequestCookies, ResponseCookies } from 'next/dist/compiled/@edge-runtime/cookies';

vi.unmock('@/lib/admin/session-cookie');

const h = vi.hoisted(() => ({ request: '', response: new Headers() }));
vi.mock('next/headers', async () => {
  const { RequestCookies: Req, ResponseCookies: Res } = await import('next/dist/compiled/@edge-runtime/cookies');
  return {
    cookies: async () => {
      const req = new Req(new Headers({ cookie: h.request }));
      const res = new Res(h.response);
      return { get: (name: string) => req.get(name), set: (name: string, value: string, o: object) => res.set(name, value, o) };
    },
  };
});

import {
  ADMIN_SESSION_SECONDS,
  adminCookieName,
  clearAdminCookie,
  clearHintCookie,
  hintCookieName,
  readAdminCookie,
  readHintCookie,
  writeAdminCookie,
  writeHintCookie,
} from '@/lib/admin/session-cookie';

const TOKEN = 'A'.repeat(43);
const lines = () =>
  h.response.getSetCookie().map((line) => {
    const [pair, ...attrs] = line.split(';').map((s) => s.trim());
    const [name, ...v] = pair.split('=');
    return { name, value: v.join('='), attrs: attrs.map((a) => a.toLowerCase()) };
  });

beforeEach(() => {
  h.request = '';
  h.response = new Headers();
});
afterEach(() => {
  delete process.env.AUTH_URL;
});

describe('admin session cookie over https', () => {
  beforeEach(() => {
    process.env.AUTH_URL = 'https://dash.podu.dev';
  });

  it('is __Host-podu.admin-session: HttpOnly, Secure, SameSite=Strict, Path=/, no Domain, 12 hours', async () => {
    expect(adminCookieName()).toBe('__Host-podu.admin-session');
    expect(ADMIN_SESSION_SECONDS).toBe(12 * 3600);
    await writeAdminCookie(TOKEN);
    const [c] = lines();
    expect(c.name).toBe('__Host-podu.admin-session');
    expect(c.value).toBe(TOKEN);
    expect(c.attrs).toEqual(expect.arrayContaining(['httponly', 'secure', 'samesite=strict', 'path=/', 'max-age=43200']));
    expect(c.attrs.some((a) => a.startsWith('domain'))).toBe(false);
  });

  it('is read only under its own name: a plain-named cookie a sibling host could set is ignored', async () => {
    h.request = `podu.admin-session=${TOKEN}; __Secure-podu.admin-session=${TOKEN}`;
    expect(await readAdminCookie()).toBeNull();
    h.request = `__Host-podu.admin-session=${TOKEN}`;
    expect(await readAdminCookie()).toBe(TOKEN);
  });

  it('clearing sends an expired cookie with the same __Host- attributes', async () => {
    await clearAdminCookie();
    const [c] = lines();
    expect(c).toMatchObject({ name: '__Host-podu.admin-session', value: '' });
    expect(c.attrs).toEqual(expect.arrayContaining(['httponly', 'secure', 'samesite=strict', 'path=/', 'max-age=0']));
  });

  it('the two-factor hint cookie is sent to /admin only: __Secure-, HttpOnly, SameSite=Strict, Path=/admin, no Domain', async () => {
    expect(hintCookieName()).toBe('__Secure-podu.admin-2fa');
    await writeHintCookie('v');
    const [set] = lines();
    // One response keeps one Set-Cookie per name (the last), so the clearing is checked on its own response.
    h.response = new Headers();
    await clearHintCookie();
    const [cleared] = lines();
    expect(set.attrs).toEqual(expect.arrayContaining(['httponly', 'secure', 'samesite=strict', 'path=/admin', 'max-age=86400']));
    expect(cleared.attrs).toEqual(expect.arrayContaining(['path=/admin', 'max-age=0']));
    for (const c of [set, cleared]) expect(c.attrs.some((a) => a.startsWith('domain'))).toBe(false);
    h.request = '__Secure-podu.admin-2fa=v';
    expect(await readHintCookie()).toBe('v');
  });
});

describe('local http', () => {
  it('plain names, no Secure flag, the same other attributes', async () => {
    expect(adminCookieName()).toBe('podu.admin-session');
    expect(hintCookieName()).toBe('podu.admin-2fa');
    await writeAdminCookie(TOKEN);
    const [c] = lines();
    expect(c.name).toBe('podu.admin-session');
    expect(c.attrs).toEqual(expect.arrayContaining(['httponly', 'samesite=strict', 'path=/', 'max-age=43200']));
    expect(c.attrs).not.toContain('secure');
  });
});

it('the stand-ins are Next cookie classes', () => {
  expect(new RequestCookies(new Headers({ cookie: 'a=1' })).get('a')?.value).toBe('1');
  expect(typeof ResponseCookies).toBe('function');
});
