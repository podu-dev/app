import { describe, it, expect, vi, afterEach } from 'vitest';
import { verifyTurnstile } from '@/lib/security/turnstile';
import { fakeSiteverify, SITEVERIFY_URL, TURNSTILE_FAIL_SECRET, TURNSTILE_PASS_SECRET, TURNSTILE_SPENT_SECRET } from '../helpers/turnstile';

const NOW = new Date('2027-02-10T10:00:00.000Z');
const now = () => NOW;
const ago = (s: number) => new Date(NOW.getTime() - s * 1000).toISOString();
const asFetch = (f: unknown) => f as typeof fetch;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('verifyTurnstile', () => {
  it('ok for the always-pass secret with www.podu.dev, the expected action and a fresh challenge; posts a form with the IP', async () => {
    vi.stubEnv('TURNSTILE_SECRET', TURNSTILE_PASS_SECRET);
    const f = fakeSiteverify({ action: 'check', challengeTs: ago(10) });
    expect(await verifyTurnstile('tok', '203.0.113.5', { action: 'check', fetchImpl: asFetch(f), now })).toBe('ok');
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(SITEVERIFY_URL);
    expect(init.method).toBe('POST');
    const form = new URLSearchParams(String(init.body));
    expect(form.get('secret')).toBe(TURNSTILE_PASS_SECRET);
    expect(form.get('response')).toBe('tok');
    expect(form.get('remoteip')).toBe('203.0.113.5');
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('omits remoteip when the address is unknown', async () => {
    vi.stubEnv('TURNSTILE_SECRET', TURNSTILE_PASS_SECRET);
    const f = fakeSiteverify({ action: 'lookup', challengeTs: ago(1) });
    expect(await verifyTurnstile('tok', null, { action: 'lookup', fetchImpl: asFetch(f), now })).toBe('ok');
    expect(new URLSearchParams(String((f.mock.calls[0] as unknown as [string, RequestInit])[1].body)).has('remoteip')).toBe(false);
  });

  it('fail for the always-fail and already-spent secrets', async () => {
    for (const secret of [TURNSTILE_FAIL_SECRET, TURNSTILE_SPENT_SECRET]) {
      vi.stubEnv('TURNSTILE_SECRET', secret);
      expect(await verifyTurnstile('tok', null, { action: 'check', fetchImpl: asFetch(fakeSiteverify()), now }), secret).toBe('fail');
    }
  });

  it('fail on a hostname mismatch (case-insensitive match otherwise)', async () => {
    vi.stubEnv('TURNSTILE_SECRET', TURNSTILE_PASS_SECRET);
    for (const hostname of ['dash.podu.dev', 'example.com', 'www.podu.dev.evil.example', '']) {
      const f = fakeSiteverify({ hostname, action: 'check', challengeTs: ago(5) });
      expect(await verifyTurnstile('tok', null, { action: 'check', fetchImpl: asFetch(f), now }), hostname).toBe('fail');
    }
    const upper = fakeSiteverify({ hostname: 'WWW.Podu.dev', action: 'check', challengeTs: ago(5) });
    expect(await verifyTurnstile('tok', null, { action: 'check', fetchImpl: asFetch(upper), now })).toBe('ok');
  });

  it('TURNSTILE_HOSTNAME replaces www.podu.dev', async () => {
    vi.stubEnv('TURNSTILE_SECRET', TURNSTILE_PASS_SECRET);
    vi.stubEnv('TURNSTILE_HOSTNAME', 'localhost');
    const local = fakeSiteverify({ hostname: 'localhost', action: 'check', challengeTs: ago(5) });
    expect(await verifyTurnstile('tok', null, { action: 'check', fetchImpl: asFetch(local), now })).toBe('ok');
    const www = fakeSiteverify({ hostname: 'www.podu.dev', action: 'check', challengeTs: ago(5) });
    expect(await verifyTurnstile('tok', null, { action: 'check', fetchImpl: asFetch(www), now })).toBe('fail');
  });

  it('fail on an action mismatch', async () => {
    vi.stubEnv('TURNSTILE_SECRET', TURNSTILE_PASS_SECRET);
    for (const action of ['lookup', '', 'claim']) {
      const f = fakeSiteverify({ action, challengeTs: ago(5) });
      expect(await verifyTurnstile('tok', null, { action: 'check', fetchImpl: asFetch(f), now }), action).toBe('fail');
    }
  });

  it('fail on a challenge older than 300 seconds or without a readable time', async () => {
    vi.stubEnv('TURNSTILE_SECRET', TURNSTILE_PASS_SECRET);
    const at = (challengeTs: string) => verifyTurnstile('tok', null, { action: 'check', fetchImpl: asFetch(fakeSiteverify({ action: 'check', challengeTs })), now });
    expect(await at(ago(300))).toBe('ok');
    expect(await at(ago(301))).toBe('fail');
    expect(await at('not a date')).toBe('fail');
    expect(await at(new Date(NOW.getTime() + 10 * 60_000).toISOString())).toBe('fail');
  });

  it('fail without calling Cloudflare when the token is missing, empty or too long', async () => {
    vi.stubEnv('TURNSTILE_SECRET', TURNSTILE_PASS_SECRET);
    const f = fakeSiteverify({ action: 'check' });
    for (const token of [undefined, '', 'x'.repeat(2049)]) {
      expect(await verifyTurnstile(token, null, { action: 'check', fetchImpl: asFetch(f), now })).toBe('fail');
    }
    expect(f).not.toHaveBeenCalled();
  });

  it('unavailable (fails closed) on a network error, a timeout, a non-2xx, an unreadable reply or internal-error', async () => {
    vi.stubEnv('TURNSTILE_SECRET', TURNSTILE_PASS_SECRET);
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const replies: (() => Promise<Response>)[] = [
      async () => {
        throw new TypeError('fetch failed');
      },
      async () => {
        throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
      },
      async () => new Response('busy', { status: 503 }),
      async () => new Response('<html>', { status: 200 }),
      async () => Response.json(null),
      async () => Response.json({ success: false, 'error-codes': ['internal-error'] }),
    ];
    for (const r of replies) expect(await verifyTurnstile('tok', null, { action: 'check', fetchImpl: asFetch(vi.fn(r)), now })).toBe('unavailable');
    for (const call of err.mock.calls) expect(JSON.stringify(call)).not.toContain(TURNSTILE_PASS_SECRET);
  });

  it('a secret Cloudflare rejects is a setup problem: unavailable and logged without the secret', async () => {
    vi.stubEnv('TURNSTILE_SECRET', 'wrong-secret');
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await verifyTurnstile('tok', null, { action: 'check', fetchImpl: asFetch(fakeSiteverify()), now })).toBe('unavailable');
    expect(err).toHaveBeenCalled();
    expect(JSON.stringify(err.mock.calls)).not.toContain('wrong-secret');
  });

  it("off when TURNSTILE_SECRET is unset or empty, without calling Cloudflare, and says so once per process", async () => {
    vi.resetModules();
    const { verifyTurnstile: fresh } = await import('@/lib/security/turnstile');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const f = vi.fn();
    vi.stubEnv('TURNSTILE_SECRET', '');
    expect(await fresh('tok', null, { action: 'check', fetchImpl: asFetch(f), now })).toBe('off');
    expect(await fresh(undefined, null, { action: 'lookup', fetchImpl: asFetch(f), now })).toBe('off');
    expect(await fresh('tok', null, { action: 'check', fetchImpl: asFetch(f), now })).toBe('off');
    expect(f).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toMatch(/Turnstile is off/);
  });
});
