import { describe, expect, it } from 'vitest';
import { CALLBACK_MAX, safeCallback, sameOriginRedirect, signinPath } from '@/lib/auth/callback-url';

describe('safeCallback: keeps same-origin paths', () => {
  it('returns a relative path with its query', () => {
    expect(safeCallback('/pods')).toBe('/pods');
    expect(safeCallback('/claim?name=alice')).toBe('/claim?name=alice');
    expect(safeCallback('/admin/users?q=octo&page=2')).toBe('/admin/users?q=octo&page=2');
    expect(safeCallback('/pods/alice')).toBe('/pods/alice');
    expect(safeCallback('/report?pod=alice')).toBe('/report?pod=alice');
  });

  it('drops a fragment and normalises dot segments', () => {
    expect(safeCallback('/pods#x')).toBe('/pods');
    expect(safeCallback('/admin/../pods')).toBe('/pods');
  });

  it('defaults to /pods when missing or empty', () => {
    for (const v of [null, undefined, '', '   ']) expect(safeCallback(v), String(v)).toBe('/pods');
  });
});

describe('safeCallback: open-redirect attempts all become /pods', () => {
  const evil = [
    '//evil.com',
    '//evil.com/pods',
    '/\\evil.com',
    '\\\\evil.com',
    '/\\/evil.com',
    'https://evil.com',
    'http://evil.com/pods',
    'HTTPS://evil.com',
    'https:evil.com',
    '%2F%2Fevil.com',
    '/%2F%2Fevil.com',
    '/%2f/evil.com',
    '/%5Cevil.com',
    '/%5cevil.com',
    '/%255Cevil.com',
    '/%252F%252Fevil.com',
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    ' /pods',
    '/pods\n//evil.com',
    '/pods\t',
    '/po\u0000ds',
    'data:text/html,x',
    'evil.com',
    '.evil.com',
    '/%',
  ];
  for (const v of evil) it(JSON.stringify(v), () => expect(safeCallback(v)).toBe('/pods'));

  it('never returns to the sign-in page itself (no loop)', () => {
    for (const v of ['/signin', '/signin?callbackUrl=/signin', '/signin/', '/signin/x', '/pods/../signin', '/SIGNIN', '/%73ignin']) {
      expect(safeCallback(v), v).toBe('/pods');
    }
  });

  it('never sends a browser to an API route', () => {
    for (const v of ['/api/x', '/api', '/api/auth/signout', '/API/pods', '/pods/../api/x']) expect(safeCallback(v), v).toBe('/pods');
  });

  it(`refuses very long input (> ${CALLBACK_MAX} characters)`, () => {
    expect(safeCallback(`/claim?name=${'a'.repeat(CALLBACK_MAX)}`)).toBe('/pods');
    expect(safeCallback(`/${'a'.repeat(CALLBACK_MAX - 1)}`)).toBe(`/${'a'.repeat(CALLBACK_MAX - 1)}`);
  });

  it('non-string input is refused', () => {
    expect(safeCallback(42 as unknown as string)).toBe('/pods');
    expect(safeCallback(['/pods'] as unknown as string)).toBe('/pods');
  });
});

describe('signinPath', () => {
  it('builds /signin?callbackUrl=<encoded safe path>', () => {
    expect(signinPath('/claim?name=alice')).toBe('/signin?callbackUrl=%2Fclaim%3Fname%3Dalice');
    expect(signinPath('/pods')).toBe('/signin?callbackUrl=%2Fpods');
  });
  it('an unsafe path falls back to /pods', () => {
    expect(signinPath('//evil.com')).toBe('/signin?callbackUrl=%2Fpods');
  });
});

describe('sameOriginRedirect (the Auth.js redirect callback)', () => {
  const base = 'https://dash.podu.dev';
  it('plain /signin stays /signin (a refused sign-in goes there; its reason is in a cookie, never the URL)', () => {
    expect(sameOriginRedirect('/signin', base)).toBe('https://dash.podu.dev/signin');
  });
  it('a refused sign-in keeps its safe destination: /signin?callbackUrl=<safe path> only', () => {
    expect(sameOriginRedirect('/signin?callbackUrl=%2Fpods%2Ffoo', base)).toBe('https://dash.podu.dev/signin?callbackUrl=%2Fpods%2Ffoo');
    expect(sameOriginRedirect('/signin?callbackUrl=%2Fclaim%3Fname%3Dx', base)).toBe('https://dash.podu.dev/signin?callbackUrl=%2Fclaim%3Fname%3Dx');
  });
  it('/signin with any other query, an unsafe destination, or another origin, goes to My Pods', () => {
    for (const u of ['/signin?error=NoVerifiedEmail', '/signin?callbackUrl=%2F%2Fevil.com', '/signin?callbackUrl=%2Fsignin', '/signin?callbackUrl=%2Fpods&error=x', 'https://evil.com/signin', '//evil.com/signin']) {
      expect(sameOriginRedirect(u, base), u).toBe('https://dash.podu.dev/pods');
    }
  });
});
