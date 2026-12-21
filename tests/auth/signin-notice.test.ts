/**
 * The real sign-in notice cookie module: name, attributes and what goes on the wire, with Next's own cookie classes
 * standing in for the request (as tests/admin/session-cookie.test.ts does).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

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

import { clearSignInNotice, noticeCookieName, readSignInDestination, readSignInNotice, writeSignInNotice } from '@/lib/auth/signin-notice';

const HTTPS = { AUTH_URL: 'https://dash.podu.dev' };
afterEach(() => {
  h.request = '';
  h.response = new Headers();
  vi.unstubAllEnvs();
});

describe('the sign-in notice cookie', () => {
  it('over https: __Host- name, HttpOnly, Secure, SameSite=Lax, Path=/, no Domain, one minute', async () => {
    vi.stubEnv('AUTH_URL', HTTPS.AUTH_URL);
    expect(noticeCookieName()).toBe('__Host-podu.signin-notice');
    await writeSignInNotice('NoVerifiedEmail');
    const [line] = h.response.getSetCookie();
    expect(line.startsWith('__Host-podu.signin-notice=NoVerifiedEmail;')).toBe(true);
    const attrs = line.toLowerCase();
    for (const a of ['httponly', 'secure', 'samesite=lax', 'path=/', 'max-age=60']) expect(attrs).toContain(a);
    expect(attrs).not.toContain('domain');
  });

  it('reads back only known codes', async () => {
    vi.stubEnv('AUTH_URL', HTTPS.AUTH_URL);
    h.request = '__Host-podu.signin-notice=RateLimited';
    expect(await readSignInNotice()).toBe('RateLimited');
    h.request = '__Host-podu.signin-notice=<script>';
    expect(await readSignInNotice()).toBeNull();
    h.request = 'podu.signin-notice=RateLimited'; // the plain name doesn't count over https
    expect(await readSignInNotice()).toBeNull();
  });

  it('never writes an unknown code; clearing expires it', async () => {
    vi.stubEnv('AUTH_URL', HTTPS.AUTH_URL);
    await writeSignInNotice('Nope' as never);
    expect(h.response.getSetCookie()).toEqual([]);
    await clearSignInNotice();
    expect(h.response.getSetCookie()[0].toLowerCase()).toContain('max-age=0');
  });

  it("reads Auth.js's callback-url cookie as a safe same-origin path, else null", async () => {
    const env = { AUTH_URL: 'https://dash.podu.dev' };
    h.request = '__Host-authjs.callback-url=' + encodeURIComponent('https://dash.podu.dev/pods/foo?tab=dns');
    expect(await readSignInDestination(env)).toBe('/pods/foo?tab=dns');
    for (const v of ['https://evil.com/pods', '//evil.com/x', 'https://dash.podu.dev/signin', 'https://dash.podu.dev/api/x']) {
      h.request = '__Host-authjs.callback-url=' + encodeURIComponent(v);
      expect(await readSignInDestination(env), v).toBeNull();
    }
    h.request = '';
    expect(await readSignInDestination(env)).toBeNull();
  });
});
