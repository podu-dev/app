import { vi } from 'vitest';

/** Cloudflare's published Turnstile test secrets (never the real ones). */
export const TURNSTILE_PASS_SECRET = '1x0000000000000000000000000000000AA';
export const TURNSTILE_FAIL_SECRET = '2x0000000000000000000000000000000AA';
export const TURNSTILE_SPENT_SECRET = '3x0000000000000000000000000000000AA';

export const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

type Reply = { hostname?: string; action?: string; challengeTs?: string };

/**
 * A stand-in for Cloudflare's siteverify that answers like the test secrets do: always-pass (1x…) succeeds with the
 * given hostname, action and challenge time; always-fail (2x…) and already-spent (3x…) fail with Cloudflare's error
 * codes. Never touches the network.
 */
export function fakeSiteverify(reply: Reply = {}) {
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url) !== SITEVERIFY_URL) throw new Error(`unexpected URL ${String(url)}`);
    const form = new URLSearchParams(String(init?.body ?? ''));
    const secret = form.get('secret');
    if (secret === TURNSTILE_FAIL_SECRET) return Response.json({ success: false, 'error-codes': ['invalid-input-response'], messages: [] });
    if (secret === TURNSTILE_SPENT_SECRET) return Response.json({ success: false, 'error-codes': ['timeout-or-duplicate'], messages: [] });
    if (secret !== TURNSTILE_PASS_SECRET) return Response.json({ success: false, 'error-codes': ['invalid-input-secret'], messages: [] });
    return Response.json({
      success: true,
      'error-codes': [],
      challenge_ts: reply.challengeTs ?? new Date().toISOString(),
      hostname: reply.hostname ?? 'www.podu.dev',
      action: reply.action ?? '',
      cdata: '',
      metadata: { interactive: false },
    });
  });
}
