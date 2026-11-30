import { describe, it, expect, vi, afterEach } from 'vitest';
import { isUnsafeUrl } from '@/lib/security/safe-browsing';

afterEach(() => vi.unstubAllEnvs());

describe('isUnsafeUrl', () => {
  it('posts both https and http URLs and returns true on a match', async () => {
    vi.stubEnv('SAFE_BROWSING_KEY', 'k123');
    const f = vi.fn(async () => new Response(JSON.stringify({ matches: [{ threatType: 'MALWARE' }] })));
    expect(await isUnsafeUrl('evil.example.com', f as unknown as typeof fetch)).toBe(true);
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://safebrowsing.googleapis.com/v4/threatMatches:find');
    expect(new Headers(init.headers).get('x-goog-api-key')).toBe('k123');
    expect(init.method).toBe('POST');
    expect(init.signal).toBeTruthy();
    const body = JSON.parse(String(init.body));
    expect(body.threatInfo.threatEntries.map((e: { url: string }) => e.url)).toEqual(['https://evil.example.com/', 'http://evil.example.com/']);
  });
  it('brackets IPv6 targets in the URLs it checks', async () => {
    vi.stubEnv('SAFE_BROWSING_KEY', 'k');
    const f = vi.fn(async () => new Response('{}'));
    await isUnsafeUrl('2001:db8::1', f as unknown as typeof fetch);
    await isUnsafeUrl('203.0.113.7', f as unknown as typeof fetch);
    const urls = (i: number) => JSON.parse(String((f.mock.calls[i] as unknown as [string, RequestInit])[1].body)).threatInfo.threatEntries.map((e: { url: string }) => e.url);
    expect(urls(0)).toEqual(['https://[2001:db8::1]/', 'http://[2001:db8::1]/']);
    expect(urls(1)).toEqual(['https://203.0.113.7/', 'http://203.0.113.7/']);
  });
  it('returns false on an empty reply', async () => {
    vi.stubEnv('SAFE_BROWSING_KEY', 'k');
    const f = vi.fn(async () => new Response('{}'));
    expect(await isUnsafeUrl('fine.example.com', f as unknown as typeof fetch)).toBe(false);
  });
  it('fails open on a network error and never logs the key', async () => {
    vi.stubEnv('SAFE_BROWSING_KEY', 'keyval');
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const f = vi.fn(async () => {
      throw new Error('fetch failed ?key=keyval');
    });
    expect(await isUnsafeUrl('x.example.com', f as unknown as typeof fetch)).toBe(false);
    expect(spy).toHaveBeenCalled();
    expect(JSON.stringify(spy.mock.calls)).not.toContain('keyval');
    spy.mockRestore();
  });
  it('fails open on a non-200 reply', async () => {
    vi.stubEnv('SAFE_BROWSING_KEY', 'k');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const f = vi.fn(async () => new Response('nope', { status: 500 }));
    expect(await isUnsafeUrl('x.example.com', f as unknown as typeof fetch)).toBe(false);
  });
  it('fails open without a key and without calling Google', async () => {
    vi.stubEnv('SAFE_BROWSING_KEY', '');
    const f = vi.fn();
    expect(await isUnsafeUrl('x.example.com', f as unknown as typeof fetch)).toBe(false);
    expect(f).not.toHaveBeenCalled();
  });
});
