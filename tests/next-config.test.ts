import { describe, expect, it } from 'vitest';
import nextConfig from '../next.config';
import { productionEnvProblem } from '../src/lib/origins';

async function headerMap() {
  const rules = await nextConfig.headers!();
  expect(rules).toHaveLength(1);
  expect(rules[0].source).toBe('/:path*');
  return Object.fromEntries(rules[0].headers.map((h) => [h.key, h.value]));
}

function directives(csp: string) {
  return Object.fromEntries(
    csp
      .split(';')
      .map((d) => d.trim())
      .filter(Boolean)
      .map((d) => {
        const [name, ...values] = d.split(/\s+/);
        return [name, values.join(' ')];
      }),
  );
}

describe('security headers', () => {
  it('sets the fixed headers on every route', async () => {
    const h = await headerMap();
    expect(h['Strict-Transport-Security']).toBe('max-age=63072000; includeSubDomains');
    expect(h['X-Content-Type-Options']).toBe('nosniff');
    expect(h['X-Frame-Options']).toBe('DENY');
    expect(h['Referrer-Policy']).toBe('strict-origin-when-cross-origin');
    expect(h['Permissions-Policy']).toBe('camera=(), microphone=(), geolocation=()');
  });

  it('Cross-Origin-Opener-Policy: same-origin (no window opened by another site keeps a handle on the dashboard)', async () => {
    // GitHub sign-in, Connect Outlook and reCAPTCHA (v3 script, v2 iframe) are redirects and frames, never popups.
    expect((await headerMap())['Cross-Origin-Opener-Policy']).toBe('same-origin');
  });

  it('every response says X-Robots-Tag: noindex (the dashboard is never indexed)', async () => {
    expect((await headerMap())['X-Robots-Tag']).toBe('noindex, nofollow');
  });

  it('CSP: self plus Google reCAPTCHA only (no GitHub avatars), no plugins, no framing, forms to self, GitHub, GitLab and the Microsoft sign-in', async () => {
    const d = directives((await headerMap())['Content-Security-Policy']);
    expect(d).toEqual({
      'default-src': "'self'",
      'script-src': "'self' 'unsafe-inline' https://www.google.com https://www.gstatic.com",
      'frame-src': 'https://www.google.com https://recaptcha.google.com',
      'style-src': "'self' 'unsafe-inline'",
      'img-src': "'self' data:",
      'font-src': "'self'",
      'connect-src': "'self'",
      'object-src': "'none'",
      'base-uri': "'none'",
      'form-action': "'self' https://github.com https://gitlab.com https://login.microsoftonline.com",
      'frame-ancestors': "'none'",
    });
  });
});

describe('CSP and Admin › Email › Connect Outlook', () => {
  // The Connect Outlook form posts to /api/admin/mail/connect, which answers 303 to the Microsoft authorize URL.
  // Browsers apply form-action to redirects after a form submission, so without that origin the sign-in is blocked.
  it('form-action allows the origin of the Microsoft authorize URL the connect route redirects to', async () => {
    const { authorizeUrl } = await import('../src/lib/mail/oauth');
    const url = authorizeUrl(
      { tenantId: 'tenant-1', clientId: 'client-1', clientSecret: 'x', mailbox: 'hello@podu.dev', from: 'noreply@podu.dev' },
      { redirectUri: 'https://dash.podu.dev/api/admin/mail/callback', state: 's', challenge: 'c' },
    );
    const d = directives((await headerMap())['Content-Security-Policy']);
    expect(d['form-action'].split(' ')).toContain(new URL(url).origin);
  });
});

describe('CSP and GitLab sign-in', () => {
  // The GitLab button on /signin posts a form that is redirected to the GitLab authorize URL. Browsers apply
  // form-action to that redirect, so without its origin a sign-in posted before hydration (or without JS) is blocked.
  it('form-action allows the origin of the GitLab provider authorize URL', async () => {
    const { PROVIDERS } = await import('../src/lib/auth/providers');
    const provider = PROVIDERS.gitlab.authjs();
    const config = typeof provider === 'function' ? provider({}) : provider;
    const authorization = config.type === 'oauth' || config.type === 'oidc' ? config.authorization : undefined;
    const url = typeof authorization === 'string' ? authorization : authorization?.url;
    expect(url).toBeTruthy();
    const d = directives((await headerMap())['Content-Security-Policy']);
    expect(d['form-action'].split(' ')).toContain(new URL(String(url)).origin);
  });
});

describe('metadata placement', () => {
  // Next 15.5 streams metadata on dynamic routes (/claim, /lookup) after </head> unless the
  // user agent matches htmlLimitedBots. Lighthouse and many crawlers need it in <head>.
  it('htmlLimitedBots matches every user agent, so metadata is resolved into <head>', () => {
    const bots = nextConfig.htmlLimitedBots;
    expect(bots).toBeInstanceOf(RegExp);
    for (const ua of ['Mozilla/5.0 Chrome/140 Lighthouse', 'Googlebot/2.1', 'curl/8.5.0', '']) {
      expect((bots as RegExp).test(ua)).toBe(true);
    }
  });
});

describe('dashboard host lock', () => {
  const KEYS = ['VERCEL_ENV', 'PUBLIC_SITE_URL', 'AUTH_URL'] as const;
  async function withEnv(env: Partial<Record<(typeof KEYS)[number], string>>, fn: () => Promise<void>) {
    const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
    for (const k of KEYS) delete process.env[k];
    Object.assign(process.env, env);
    try {
      await fn();
    } finally {
      for (const k of KEYS) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  }
  const prod = { VERCEL_ENV: 'production', PUBLIC_SITE_URL: 'https://www.podu.dev', AUTH_URL: 'https://dash.podu.dev' };

  it('production: every other host gets a 308 to dash.podu.dev, same path', () =>
    withEnv(prod, async () => {
      expect(await nextConfig.redirects!()).toEqual([
        { source: '/:path*', missing: [{ type: 'host', value: 'dash.podu.dev' }], destination: 'https://dash.podu.dev/:path*', permanent: true },
      ]);
    }));

  it('previews, local runs and a missing or non-https AUTH_URL are never forced', async () => {
    for (const env of [
      { ...prod, VERCEL_ENV: 'preview' },
      { ...prod, VERCEL_ENV: undefined },
      { ...prod, AUTH_URL: undefined },
      { ...prod, AUTH_URL: 'http://dash.podu.dev' },
      { ...prod, AUTH_URL: 'not a url' },
    ]) {
      const clean = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined)) as Record<string, string>;
      await withEnv(clean, async () => {
        expect(await nextConfig.redirects!()).toEqual([]);
      });
    }
  });
});

describe('production build environment check', () => {
  const prod = { VERCEL_ENV: 'production', PUBLIC_SITE_URL: 'https://www.podu.dev', AUTH_URL: 'https://dash.podu.dev' };

  it('a complete production environment passes', () => {
    expect(productionEnvProblem(prod)).toBeNull();
    expect(productionEnvProblem({ ...prod, AUTH_URL: 'https://dash.podu.dev/api/auth' })).toBeNull();
  });

  it('previews and local builds are never stopped', () => {
    expect(productionEnvProblem({})).toBeNull();
    expect(productionEnvProblem({ VERCEL_ENV: 'preview' })).toBeNull();
  });

  it('production without PUBLIC_SITE_URL, with a broken one, or without an https AUTH_URL: a clear message', () => {
    expect(productionEnvProblem({ ...prod, PUBLIC_SITE_URL: undefined })).toBe('Podu production build stopped: PUBLIC_SITE_URL is not set (expected https://www.podu.dev).');
    expect(productionEnvProblem({ ...prod, PUBLIC_SITE_URL: 'http://localhost:3001' })).toMatch(/PUBLIC_SITE_URL must be an https origin/);
    expect(productionEnvProblem({ ...prod, PUBLIC_SITE_URL: 'https://www.podu.dev/x' })).toMatch(/PUBLIC_SITE_URL must be an https origin/);
    for (const AUTH_URL of [undefined, '', 'http://dash.podu.dev', 'not a url']) {
      expect(productionEnvProblem({ ...prod, AUTH_URL }), String(AUTH_URL)).toBe('Podu production build stopped: AUTH_URL must be an https URL (expected https://dash.podu.dev).');
    }
    expect(productionEnvProblem({ VERCEL_ENV: 'production' })).toBe(
      'Podu production build stopped: PUBLIC_SITE_URL is not set (expected https://www.podu.dev); AUTH_URL must be an https URL (expected https://dash.podu.dev).',
    );
  });
});

