import { describe, expect, it, vi } from 'vitest';
import { enabledProvider, enabledProviders, PROVIDERS, type FetchFn } from '@/lib/auth/providers';

const GH_PROFILE = { id: 108043975, login: 'octo', created_at: '2020-01-02T03:04:05Z', email: 'public@example.com' };
const GL_PROFILE = { id: 4242, username: 'gl-octo', created_at: '2021-05-06T07:08:09Z', email: 'me@example.com', confirmed_at: '2021-05-06T08:00:00Z' };

/** A fake fetch that answers GET /user/emails with `emails` (or a status) and records the calls. */
function fakeFetch(emails: unknown, status = 200): FetchFn & { calls: { url: string; init?: RequestInit }[] } {
  const calls: { url: string; init?: RequestInit }[] = [];
  const f = (async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(emails), { status, headers: { 'content-type': 'application/json' } });
  }) as FetchFn & { calls: typeof calls };
  f.calls = calls;
  return f;
}

describe('enabledProviders', () => {
  it('GitHub only when the GitLab variables are missing or one of them is empty', () => {
    expect(enabledProviders({}).map((p) => p.id)).toEqual(['github']);
    expect(enabledProviders({ AUTH_GITLAB_ID: 'x' }).map((p) => p.id)).toEqual(['github']);
    expect(enabledProviders({ AUTH_GITLAB_ID: 'x', AUTH_GITLAB_SECRET: ' ' }).map((p) => p.id)).toEqual(['github']);
    expect(enabledProvider('gitlab', { AUTH_GITLAB_SECRET: 'y' })).toBeNull();
  });

  it('GitHub and GitLab when both GitLab variables are set', () => {
    const env = { AUTH_GITLAB_ID: 'x', AUTH_GITLAB_SECRET: 'y' };
    expect(enabledProviders(env).map((p) => p.id)).toEqual(['github', 'gitlab']);
    expect(enabledProviders(env).map((p) => p.label)).toEqual(['GitHub', 'GitLab']);
    expect(enabledProvider('gitlab', env)?.id).toBe('gitlab');
    expect(enabledProvider('google', env)).toBeNull();
    expect(enabledProvider('__proto__', env)).toBeNull();
  });

  it('GitLab is gitlab.com and asks for read_user only; GitHub keeps its default scopes', () => {
    const gl = (PROVIDERS.gitlab.authjs() as unknown as (o: object) => { id: string; authorization: string })({});
    expect(gl.id).toBe('gitlab');
    const auth = new URL(gl.authorization);
    expect(auth.origin).toBe('https://gitlab.com');
    expect(auth.searchParams.get('scope')).toBe('read_user');
    const gh = (PROVIDERS.github.authjs() as unknown as (o?: object) => { id: string; authorization: { params: { scope: string } } })();
    expect(gh.id).toBe('github');
    expect(gh.authorization.params.scope).toBe('read:user user:email');
    expect(PROVIDERS.gitlab.env).toEqual({ id: 'AUTH_GITLAB_ID', secret: 'AUTH_GITLAB_SECRET' });
    expect(PROVIDERS.github.env).toEqual({ id: 'AUTH_GITHUB_ID', secret: 'AUTH_GITHUB_SECRET' });
  });
});

describe('GitHub fetchVerified', () => {
  const verify = PROVIDERS.github.fetchVerified;

  it('takes the id, login and date from the profile and only the primary verified email from /user/emails', async () => {
    const f = fakeFetch([
      { email: 'other@example.com', primary: false, verified: true },
      { email: 'Main@Example.com', primary: true, verified: true },
    ]);
    const v = await verify({ accessToken: 'tok', profile: GH_PROFILE }, f);
    expect(v).toEqual({
      providerAccountId: '108043975',
      login: 'octo',
      accountCreatedAt: new Date(GH_PROFILE.created_at),
      verifiedEmail: 'Main@Example.com',
      emailUnknown: false,
      extra: { twoFactor: undefined },
    });
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0].url).toBe('https://api.github.com/user/emails');
    expect(new Headers(f.calls[0].init?.headers).get('authorization')).toBe('Bearer tok');
  });

  it('never uses profile.email, an unverified primary or a verified non-primary address', async () => {
    for (const list of [
      [{ email: 'p@example.com', primary: true, verified: false }],
      [{ email: 'v@example.com', primary: false, verified: true }],
      [{ email: 'x@example.com', primary: 'true', verified: 'true' }],
      [],
    ]) {
      const v = await verify({ accessToken: 'tok', profile: GH_PROFILE }, fakeFetch(list));
      expect(v?.verifiedEmail, JSON.stringify(list)).toBeNull();
      expect(v?.emailUnknown).toBe(false);
    }
  });

  it('a failed or odd /user/emails answer, or no token, marks the email unknown', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const throwing: FetchFn = async () => {
      throw new TypeError('fetch failed');
    };
    for (const [input, f] of [
      [{ accessToken: 'tok', profile: GH_PROFILE }, fakeFetch({ message: 'Bad credentials' }, 401)],
      [{ accessToken: 'tok', profile: GH_PROFILE }, fakeFetch({ not: 'a list' })],
      [{ accessToken: 'tok', profile: GH_PROFILE }, throwing],
      [{ profile: GH_PROFILE }, fakeFetch([{ email: 'm@example.com', primary: true, verified: true }])],
    ] as const) {
      const v = await verify(input, f);
      expect(v).toMatchObject({ providerAccountId: '108043975', verifiedEmail: null, emailUnknown: true });
    }
    spy.mockRestore();
  });

  it('reports two-factor status only when GitHub gives a boolean', async () => {
    const f = () => fakeFetch([]);
    expect((await verify({ accessToken: 't', profile: { ...GH_PROFILE, two_factor_authentication: true } }, f()))?.extra).toEqual({ twoFactor: true });
    expect((await verify({ accessToken: 't', profile: { ...GH_PROFILE, two_factor_authentication: false } }, f()))?.extra).toEqual({ twoFactor: false });
    expect((await verify({ accessToken: 't', profile: { ...GH_PROFILE, two_factor_authentication: 'yes' } }, f()))?.extra).toEqual({ twoFactor: undefined });
  });

  it.each([
    ['no id', { ...GH_PROFILE, id: undefined }],
    ['zero id', { ...GH_PROFILE, id: 0 }],
    ['negative id', { ...GH_PROFILE, id: -5 }],
    ['non-numeric id', { ...GH_PROFILE, id: 'abc' }],
    ['unsafe id', { ...GH_PROFILE, id: '99999999999999999999' }],
    ['no login', { ...GH_PROFILE, login: '' }],
    ['no created_at', { ...GH_PROFILE, created_at: undefined }],
    ['bad created_at', { ...GH_PROFILE, created_at: 'not a date' }],
    ['no profile', null],
  ])('refuses a profile with %s', async (_l, profile) => {
    expect(await verify({ accessToken: 't', profile }, fakeFetch([]))).toBeNull();
  });
});

describe('GitLab fetchVerified', () => {
  const verify = PROVIDERS.gitlab.fetchVerified;

  it('takes id, username and created_at, and the email when confirmed_at is set', async () => {
    expect(await verify({ accessToken: 't', profile: GL_PROFILE })).toEqual({
      providerAccountId: '4242',
      login: 'gl-octo',
      accountCreatedAt: new Date(GL_PROFILE.created_at),
      verifiedEmail: 'me@example.com',
      emailUnknown: false,
      extra: { twoFactor: undefined },
    });
  });

  it('two_factor_enabled becomes extra.twoFactor when it is a boolean, else undefined (not reported)', async () => {
    expect((await verify({ accessToken: 't', profile: { ...GL_PROFILE, two_factor_enabled: true } }))?.extra).toEqual({ twoFactor: true });
    expect((await verify({ accessToken: 't', profile: { ...GL_PROFILE, two_factor_enabled: false } }))?.extra).toEqual({ twoFactor: false });
    expect((await verify({ accessToken: 't', profile: { ...GL_PROFILE, two_factor_enabled: 'false' } }))?.extra).toEqual({ twoFactor: undefined });
    expect((await verify({ accessToken: 't', profile: GL_PROFILE }))?.extra).toEqual({ twoFactor: undefined });
  });

  it('an unconfirmed or empty email is never verified', async () => {
    for (const p of [{ ...GL_PROFILE, confirmed_at: null }, { ...GL_PROFILE, confirmed_at: undefined }, { ...GL_PROFILE, email: '' }, { ...GL_PROFILE, email: null }]) {
      const v = await verify({ accessToken: 't', profile: p });
      expect(v?.verifiedEmail).toBeNull();
      expect(v?.providerAccountId).toBe('4242');
    }
  });

  it.each([
    ['no id', { ...GL_PROFILE, id: undefined }],
    ['zero id', { ...GL_PROFILE, id: 0 }],
    ['no username', { ...GL_PROFILE, username: '  ' }],
    ['bad created_at', { ...GL_PROFILE, created_at: 'x' }],
  ])('refuses a profile with %s', async (_l, profile) => {
    expect(await verify({ accessToken: 't', profile })).toBeNull();
  });
});
