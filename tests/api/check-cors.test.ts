import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { createTestDb } from '../helpers/db';
import { FakeDnsProvider } from '@/lib/dns/fake';

const h = vi.hoisted(() => ({ deps: null as unknown }));
vi.mock('@/auth', () => ({ auth: async () => null }));
vi.mock('@/lib/deps', () => ({ getDeps: () => h.deps }));

import { POST as CHECK } from '@/app/api/check/route';

const WWW = 'https://www.podu.dev';
let n = 40;
const check = (origin: string) =>
  CHECK(
    new Request('https://dash.podu.dev/api/check', {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json', 'x-forwarded-for': `203.0.113.${n++}` },
      body: JSON.stringify({ name: 'freename' }),
    }),
  );

beforeAll(async () => {
  h.deps = { db: await createTestDb(), dns: new FakeDnsProvider() };
});
// Turnstile off: these tests are about the Origin rule alone (tests/api/www-apis.test.ts covers the rest).
beforeEach(() => {
  vi.stubEnv('TURNSTILE_SECRET', '');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('POST /api/check: Origin', () => {
  it('www is allowed whether or not PUBLIC_SITE_URL is set; the body is the NameCheck', async () => {
    for (const site of ['', WWW, `${WWW}/`]) {
      vi.stubEnv('PUBLIC_SITE_URL', site);
      const r = await check(WWW);
      expect(r.status, site).toBe(200);
      expect(await r.json()).toEqual({ status: 'free' });
      expect(r.headers.get('access-control-allow-origin')).toBe(WWW);
      expect(r.headers.get('access-control-allow-credentials')).toBeNull();
    }
  });

  it('a trailing slash in a development PUBLIC_SITE_URL still matches the browser Origin', async () => {
    vi.stubEnv('PUBLIC_SITE_URL', 'http://localhost:4000/');
    expect((await check('http://localhost:4000')).headers.get('access-control-allow-origin')).toBe('http://localhost:4000');
  });

  it('look-alike origins are 403 without Allow-Origin', async () => {
    vi.stubEnv('PUBLIC_SITE_URL', WWW);
    for (const o of ['https://evil.example', 'https://dash.podu.dev', 'https://www.podu.dev:8443', 'http://localhost.evil.example', 'https://WWW.podu.dev']) {
      const r = await check(o);
      expect(r.status, o).toBe(403);
      expect(r.headers.get('access-control-allow-origin'), o).toBeNull();
    }
  });
});
