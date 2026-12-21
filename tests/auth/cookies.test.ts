import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { Auth } from '@auth/core';
import { encode } from '@auth/core/jwt';
import { NextRequest } from 'next/server';

vi.mock('@/db/client', () => ({ getDb: () => ({}) }));

import { authConfig } from '@/lib/auth/config';
import { authCookies, sessionCookieName, sessionCookiePattern } from '@/lib/auth/cookies';
import { middleware } from '@/middleware';

const SECRET = 'test-secret-'.repeat(4);
const DASH = 'https://dash.podu.dev';
const HOST_SESSION = '__Host-authjs.session-token';

const run = (req: Request) =>
  Auth(req, {
    ...authConfig(),
    secret: SECRET,
    trustHost: true,
    basePath: '/api/auth',
  });

/** Every Set-Cookie header of a response, split into name and attributes. */
function cookies(res: Response) {
  return res.headers.getSetCookie().map((line) => {
    const [pair, ...attrs] = line.split(';').map((s) => s.trim());
    return { name: pair.split('=')[0], attrs: attrs.map((a) => a.toLowerCase()) };
  });
}

/** What a browser requires of a __Host- cookie: Secure, Path=/, no Domain. Plus HttpOnly and SameSite=Lax. */
function expectHostCookies(list: ReturnType<typeof cookies>) {
  expect(list.length).toBeGreaterThan(0);
  for (const c of list) {
    expect(c.name.startsWith('__Host-authjs.'), c.name).toBe(true);
    expect(c.attrs.some((a) => a.startsWith('domain')), c.name).toBe(false);
    expect(c.attrs, c.name).toContain('secure');
    expect(c.attrs, c.name).toContain('httponly');
    expect(c.attrs, c.name).toContain('path=/');
    expect(c.attrs, c.name).toContain('samesite=lax');
  }
}

const token = (name: string, t: Record<string, unknown>) => encode({ token: t, secret: SECRET, salt: name });

/** The signed-in user Auth.js reads from the cookies (GET /api/auth/session), or null. */
async function sessionOf(cookie: string): Promise<{ id: number; login: string } | null> {
  const res = await run(new Request(`${DASH}/api/auth/session`, { headers: { cookie } }));
  expect(res.status).toBe(200);
  const body = (await res.json()) as { user?: { id: number; login: string } } | null;
  return body?.user ?? null;
}

describe('Auth.js cookies over https (AUTH_URL https): __Host- names, host-only', () => {
  beforeEach(() => {
    process.env.AUTH_URL = DASH;
  });
  afterEach(() => {
    delete process.env.AUTH_URL;
  });

  it('the config names every Auth.js cookie __Host-, Secure, Path=/, no Domain', () => {
    const c = authConfig().cookies!;
    for (const key of ['sessionToken', 'callbackUrl', 'csrfToken', 'pkceCodeVerifier', 'state', 'nonce', 'webauthnChallenge'] as const) {
      expect(c[key]?.name, key).toMatch(/^__Host-authjs\./);
      expect(c[key]?.options, key).toMatchObject({ secure: true, path: '/', httpOnly: true, sameSite: 'lax' });
      expect(c[key]?.options, key).not.toHaveProperty('domain');
    }
    expect(sessionCookieName()).toBe(HOST_SESSION);
  });

  it('the CSRF cookie', async () => {
    const res = await run(new Request(`${DASH}/api/auth/csrf`));
    expect(res.status).toBe(200);
    const list = cookies(res);
    expect(list.map((c) => c.name)).toContain('__Host-authjs.csrf-token');
    expectHostCookies(list);
  });

  it('starting GitHub sign-in: state, PKCE and callback cookies', async () => {
    const csrfRes = await run(new Request(`${DASH}/api/auth/csrf`));
    const { csrfToken } = (await csrfRes.json()) as { csrfToken: string };
    const csrfCookie = csrfRes.headers.getSetCookie().map((l) => l.split(';')[0]).join('; ');
    const res = await run(
      new Request(`${DASH}/api/auth/signin/github`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: csrfCookie },
        body: new URLSearchParams({ csrfToken, callbackUrl: `${DASH}/pods` }),
      }),
    );
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toMatch(/^https:\/\/github\.com\/login\/oauth\/authorize\?/);
    expect(new URL(res.headers.get('location')!).searchParams.get('redirect_uri')).toBe(`${DASH}/api/auth/callback/github`);
    const list = cookies(res);
    expect(list.map((c) => c.name)).toEqual(expect.arrayContaining(['__Host-authjs.pkce.code_verifier', '__Host-authjs.callback-url']));
    expectHostCookies(list);
    // PKCE / state keep Auth.js's 15-minute lifetime.
    expect(list.find((c) => c.name === '__Host-authjs.pkce.code_verifier')!.attrs.some((a) => a.startsWith('max-age=900') || a.startsWith('expires='))).toBe(true);
  });

  it('the session cookie (re-issued on /session)', async () => {
    const t = await token(HOST_SESSION, { uid: 7, login: 'zed', provider: 'github', pid: '7', sub: '7' });
    const res = await run(new Request(`${DASH}/api/auth/session`, { headers: { cookie: `${HOST_SESSION}=${t}` } }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ user: { id: 7, login: 'zed' } });
    const list = cookies(res);
    expect(list.map((c) => c.name)).toContain(HOST_SESSION);
    expectHostCookies(list);
  });

  it('a tossed __Secure- or plain session cookie (from a sibling pod) is ignored, alone or sent first', async () => {
    for (const name of ['__Secure-authjs.session-token', 'authjs.session-token']) {
      const attacker = await token(name, { uid: 666, login: 'mallory', provider: 'github', pid: '666', sub: '666' });
      expect(await sessionOf(`${name}=${attacker}`), name).toBeNull();
      const victim = await token(HOST_SESSION, { uid: 7, login: 'zed', provider: 'github', pid: '7', sub: '7' });
      expect(await sessionOf(`${name}=${attacker}; ${HOST_SESSION}=${victim}`), name).toMatchObject({ id: 7, login: 'zed' });
    }
  });

  it('a chunked session cookie (.0, .1) under the __Host- name still works', async () => {
    const t = await token(HOST_SESSION, { uid: 7, login: 'zed', provider: 'github', pid: '7', sub: '7' });
    const cut = Math.floor(t.length / 2);
    expect(await sessionOf(`${HOST_SESSION}.0=${t.slice(0, cut)}; ${HOST_SESSION}.1=${t.slice(cut)}`)).toMatchObject({ id: 7, login: 'zed' });
  });

  it('a large session is written in __Host- chunks', async () => {
    const t = await token(HOST_SESSION, { uid: 7, login: 'zed', provider: 'github', pid: '7', sub: '7', pad: 'x'.repeat(6000) });
    const res = await run(new Request(`${DASH}/api/auth/session`, { headers: { cookie: `${HOST_SESSION}=${t}` } }));
    const names = cookies(res).map((c) => c.name);
    expect(names).toEqual(expect.arrayContaining([`${HOST_SESSION}.0`, `${HOST_SESSION}.1`]));
    expectHostCookies(cookies(res));
  });

  it('middleware: only the __Host- session name (or its chunks) counts as signed in', () => {
    const at = (cookie: string) => middleware(new NextRequest(`${DASH}/`, { headers: { cookie } })).headers.get('location');
    expect(at(`${HOST_SESSION}=x`)).toBe(`${DASH}/pods`);
    expect(at(`${HOST_SESSION}.0=x; ${HOST_SESSION}.1=y`)).toBe(`${DASH}/pods`);
    for (const tossed of ['__Secure-authjs.session-token=x', 'authjs.session-token=x', '__Secure-authjs.session-token.0=x', `${HOST_SESSION}x=y`]) {
      expect(at(tossed), tossed).toBe(`${DASH}/signin`);
    }
  });
});

describe('Auth.js cookies over local http (AUTH_URL http): plain default names', () => {
  beforeEach(() => {
    process.env.AUTH_URL = 'http://localhost:3000';
  });
  afterEach(() => {
    delete process.env.AUTH_URL;
  });

  it('no cookie option (Auth.js defaults, no Domain), plain session name', async () => {
    expect(authConfig().cookies).toBeUndefined();
    expect(sessionCookieName()).toBe('authjs.session-token');
    expect(sessionCookiePattern().test('authjs.session-token.1')).toBe(true);
    const res = await run(new Request('http://localhost:3000/api/auth/csrf'));
    const list = cookies(res);
    expect(list.map((c) => c.name)).toContain('authjs.csrf-token');
    for (const c of list) expect(c.attrs.some((a) => a.startsWith('domain'))).toBe(false);
  });

  it('AUTH_URL unset or not a URL: no cookie option', () => {
    expect(authCookies({})).toBeUndefined();
    expect(authCookies({ AUTH_URL: 'dash.podu.dev' })).toBeUndefined();
    expect(authCookies({ AUTH_URL: 'https://dash.podu.dev' })).toBeDefined();
  });
});
