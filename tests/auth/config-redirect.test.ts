import { describe, expect, it, vi } from 'vitest';

vi.mock('@/db/client', () => ({ getDb: vi.fn() }));

import { authConfig } from '@/lib/auth/config';

const BASE = 'https://dash.podu.dev';
const redirect = (url: string) => authConfig().callbacks!.redirect!({ url, baseUrl: BASE }) as string;

describe('Auth.js config: sign-in pages', () => {
  it('signs in and shows errors on /signin', () => {
    expect(authConfig().pages).toEqual({ signIn: '/signin', error: '/signin' });
  });
});

describe('Auth.js redirect callback: same origin only', () => {
  it('keeps a relative or same-origin path and query', () => {
    expect(redirect('/claim?name=alice')).toBe(`${BASE}/claim?name=alice`);
    expect(redirect(`${BASE}/admin/users?q=x`)).toBe(`${BASE}/admin/users?q=x`);
  });

  it('sends everything else to My Pods on this origin', () => {
    for (const url of ['https://evil.com', 'https://evil.com/pods', '//evil.com', '/\\evil.com', 'javascript:alert(1)', 'https://dash.podu.dev.evil.com/pods', 'http://dash.podu.dev/pods', '/api/auth/signin', '/%2F%2Fevil.com']) {
      expect(redirect(url), url).toBe(`${BASE}/pods`);
    }
  });

  it('allows /signin itself (where sign-out lands) but never with a callback chain', () => {
    expect(redirect('/signin')).toBe(`${BASE}/signin`);
    expect(redirect(`${BASE}/signin`)).toBe(`${BASE}/signin`);
    expect(redirect('/signin?callbackUrl=https://evil.com')).toBe(`${BASE}/pods`);
  });
});
