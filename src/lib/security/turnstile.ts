const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TIMEOUT_MS = 5000;
/** A token whose challenge was solved longer ago than this is refused (Cloudflare's own token lifetime is 300 s). */
const MAX_AGE_S = 300;
/** Some leeway for a challenge time slightly ahead of our clock; anything further ahead is refused. */
const MAX_SKEW_S = 60;
/** Cloudflare documents tokens of up to 2048 characters. */
const TOKEN_MAX = 2048;
const DEFAULT_HOSTNAME = 'www.podu.dev';

/** The two www calls that carry a token; the widget sets the same `action` when it renders. */
export type TurnstileAction = 'check' | 'lookup';

/**
 * - ok: Cloudflare confirmed the token for our hostname and this action, solved in the last 300 s
 * - fail: no token, or Cloudflare (or our hostname / action / age checks) refused it
 * - unavailable: Cloudflare couldn't be asked or gave no usable answer, or refused our secret; callers fail closed (503)
 * - off: TURNSTILE_SECRET is not set, so there is nothing to verify against (callers rely on rate limits + Origin)
 */
export type TurnstileResult = 'ok' | 'fail' | 'unavailable' | 'off';

type Reply = { success?: unknown; hostname?: unknown; action?: unknown; challenge_ts?: unknown; 'error-codes'?: unknown };

let warnedOff = false;

const expectedHostname = (): string => (process.env.TURNSTILE_HOSTNAME || DEFAULT_HOSTNAME).toLowerCase();

const errorCodes = (data: Reply): string[] => (Array.isArray(data['error-codes']) ? data['error-codes'].filter((c): c is string => typeof c === 'string') : []);

/** Whether `ts` (Cloudflare's ISO challenge time) is a real time no older than MAX_AGE_S and not far in the future. */
function fresh(ts: unknown, now: Date): boolean {
  if (typeof ts !== 'string') return false;
  const at = Date.parse(ts);
  if (Number.isNaN(at)) return false;
  const age = (now.getTime() - at) / 1000;
  return age <= MAX_AGE_S && age >= -MAX_SKEW_S;
}

/** Posts the token to siteverify; the parsed reply, or null when Cloudflare gave no usable answer (logged, class only). */
async function siteVerify(secret: string, token: string, ip: string | null, fetchImpl: typeof fetch): Promise<Reply | null> {
  const form = new URLSearchParams({ secret, response: token });
  if (ip) form.set('remoteip', ip);
  try {
    const res = await fetchImpl(VERIFY_URL, { method: 'POST', body: form, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) {
      console.error('Turnstile verification failed', `HTTP ${res.status}`);
      return null;
    }
    const data: unknown = await res.json();
    if (data && typeof data === 'object' && !Array.isArray(data)) return data as Reply;
    console.error('Turnstile verification failed', 'unreadable reply');
    return null;
  } catch (e) {
    // Only the error class: messages from fetch can echo request details.
    console.error('Turnstile verification failed', e instanceof Error ? e.name : 'unknown error');
    return null;
  }
}

/**
 * Verifies an invisible Cloudflare Turnstile token from the public site (www name check and Look up) server-side: it
 * must succeed, be solved on TURNSTILE_HOSTNAME (default www.podu.dev), carry `opts.action`, and be at most 300 s old.
 * Never logs the secret or the token. With TURNSTILE_SECRET unset it answers 'off' and warns once per process, so the
 * APIs keep working on rate limits and the Origin check alone until the secret is configured.
 */
export async function verifyTurnstile(
  token: string | undefined,
  ip: string | null,
  opts: { action: TurnstileAction; fetchImpl?: typeof fetch; now?: () => Date },
): Promise<TurnstileResult> {
  const secret = process.env.TURNSTILE_SECRET;
  if (!secret) {
    if (!warnedOff) {
      warnedOff = true;
      console.warn('Turnstile is off (TURNSTILE_SECRET is not set): the www name check and Look up rely on rate limits and the Origin check only.');
    }
    return 'off';
  }
  if (!token || token.length > TOKEN_MAX) return 'fail';
  const data = await siteVerify(secret, token, ip, opts.fetchImpl ?? fetch);
  if (!data) return 'unavailable';
  if (data.success !== true) {
    const codes = errorCodes(data);
    if (codes.includes('missing-input-secret') || codes.includes('invalid-input-secret')) {
      console.error('Turnstile verification failed', 'Cloudflare refused TURNSTILE_SECRET');
      return 'unavailable';
    }
    if (codes.includes('internal-error')) {
      console.error('Turnstile verification failed', 'internal-error');
      return 'unavailable';
    }
    return 'fail';
  }
  const hostOk = typeof data.hostname === 'string' && data.hostname.toLowerCase() === expectedHostname();
  const now = (opts.now ?? (() => new Date()))();
  return hostOk && data.action === opts.action && fresh(data.challenge_ts, now) ? 'ok' : 'fail';
}
