const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const TIMEOUT_MS = 5000;
const MAX_AGE_S = 300;
const MAX_SKEW_S = 60;
const TOKEN_MAX = 2048;
const DEFAULT_HOSTNAME = 'www.podu.dev';

export type TurnstileAction = 'check' | 'lookup';

export type TurnstileResult = 'ok' | 'fail' | 'unavailable' | 'off';

type Reply = { success?: unknown; hostname?: unknown; action?: unknown; challenge_ts?: unknown; 'error-codes'?: unknown };

let warnedOff = false;

const expectedHostname = (): string => (process.env.TURNSTILE_HOSTNAME || DEFAULT_HOSTNAME).toLowerCase();

const errorCodes = (data: Reply): string[] => (Array.isArray(data['error-codes']) ? data['error-codes'].filter((c): c is string => typeof c === 'string') : []);

function fresh(ts: unknown, now: Date): boolean {
  if (typeof ts !== 'string') return false;
  const at = Date.parse(ts);
  if (Number.isNaN(at)) return false;
  const age = (now.getTime() - at) / 1000;
  return age <= MAX_AGE_S && age >= -MAX_SKEW_S;
}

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
    console.error('Turnstile verification failed', e instanceof Error ? e.name : 'unknown error');
    return null;
  }
}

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
