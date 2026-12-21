import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Auth } from '@auth/core';
import { encode } from '@auth/core/jwt';

vi.mock('@/db/client', () => ({ getDb: () => ({}) }));

import { authConfig } from '@/lib/auth/config';

/**
 * Sign-out and __Host- cookies: a browser only accepts the deletion of a __Host- cookie if the deleting
 * Set-Cookie is itself valid for the prefix (Secure, Path=/, no Domain). Sign-out must clear the session (also every
 * chunk) that way, or the session would survive a sign-out over https.
 */
const SECRET = 'test-secret-'.repeat(4);
const DASH = 'https://dash.podu.dev';
const HOST_SESSION = '__Host-authjs.session-token';
const run = (req: Request) => Auth(req, { ...authConfig(), secret: SECRET, trustHost: true, basePath: '/api/auth' });

const parse = (res: Response) =>
  res.headers.getSetCookie().map((line) => {
    const [pair, ...attrs] = line.split(';').map((s) => s.trim());
    const [name, ...v] = pair.split('=');
    return { name, value: v.join('='), attrs: attrs.map((a) => a.toLowerCase()) };
  });

const expired = (attrs: string[]) => attrs.includes('max-age=0') || attrs.some((a) => a.startsWith('expires=thu, 01 jan 1970'));

async function signOut(sessionCookies: string) {
  const csrfRes = await run(new Request(`${DASH}/api/auth/csrf`));
  const { csrfToken } = (await csrfRes.json()) as { csrfToken: string };
  const csrfCookie = csrfRes.headers.getSetCookie().map((l) => l.split(';')[0]).join('; ');
  return run(
    new Request(`${DASH}/api/auth/signout`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: `${csrfCookie}; ${sessionCookies}` },
      body: new URLSearchParams({ csrfToken, callbackUrl: `${DASH}/signin` }),
    }),
  );
}

describe('sign-out over https clears the __Host- session cookie in a form the browser accepts', () => {
  beforeEach(() => {
    process.env.AUTH_URL = DASH;
  });
  afterEach(() => {
    delete process.env.AUTH_URL;
  });

  it('single cookie', async () => {
    const t = await encode({ token: { uid: 7, login: 'zed', sub: '7' }, secret: SECRET, salt: HOST_SESSION });
    const res = await signOut(`${HOST_SESSION}=${t}`);
    expect([302, 303]).toContain(res.status);
    const cleared = parse(res).filter((c) => c.name === HOST_SESSION);
    expect(cleared).toHaveLength(1);
    const { attrs, value } = cleared[0];
    expect(value).toBe('');
    expect(expired(attrs), attrs.join('; ')).toBe(true);
    expect(attrs).toContain('secure');
    expect(attrs).toContain('path=/');
    expect(attrs.some((a) => a.startsWith('domain'))).toBe(false);
  });

  it('chunked cookie: every chunk cleared with Secure, Path=/, no Domain', async () => {
    const t = await encode({ token: { uid: 7, login: 'zed', sub: '7' }, secret: SECRET, salt: HOST_SESSION });
    const cut = Math.floor(t.length / 2);
    const res = await signOut(`${HOST_SESSION}.0=${t.slice(0, cut)}; ${HOST_SESSION}.1=${t.slice(cut)}`);
    const cleared = parse(res).filter((c) => c.name.startsWith(HOST_SESSION));
    expect(cleared.map((c) => c.name).sort()).toEqual(expect.arrayContaining([`${HOST_SESSION}.0`, `${HOST_SESSION}.1`]));
    for (const c of cleared) {
      expect(expired(c.attrs), `${c.name} ${c.attrs.join('; ')}`).toBe(true);
      expect(c.attrs, c.name).toContain('secure');
      expect(c.attrs, c.name).toContain('path=/');
      expect(c.attrs.some((a) => a.startsWith('domain')), c.name).toBe(false);
    }
  });
});
