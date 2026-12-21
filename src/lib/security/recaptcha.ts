const VERIFY_URL = 'https://www.google.com/recaptcha/api/siteverify';
const TIMEOUT_MS = 8000;
const MIN_SCORE = 0.5;
const FAIL = { ok: false, score: 0 } as const;

type SiteVerifyReply = { success?: unknown; action?: unknown; score?: unknown; hostname?: unknown };

/**
 * Posts one token to Google's siteverify. Returns the parsed reply, or null on a missing secret, a network error or an
 * unreadable reply (callers fail closed on null). Never logs the secret or the token.
 */
async function siteVerify(secretVar: 'RECAPTCHA_SECRET' | 'RECAPTCHA_V2_SECRET', token: string, ip: string | null, fetchImpl: typeof fetch): Promise<SiteVerifyReply | null> {
  const secret = process.env[secretVar];
  if (!secret) {
    console.error(`reCAPTCHA is not configured (${secretVar} missing)`);
    return null;
  }
  const form = new URLSearchParams({ secret, response: token });
  if (ip) form.set('remoteip', ip);
  try {
    const res = await fetchImpl(VERIFY_URL, { method: 'POST', body: form, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data: unknown = await res.json();
    return data && typeof data === 'object' ? (data as SiteVerifyReply) : {};
  } catch (e) {
    // Only the error class and status are logged: messages from fetch can echo request details.
    console.error('reCAPTCHA verification failed', e instanceof Error ? e.name : 'unknown error');
    return null;
  }
}

const hostMatches = (data: SiteVerifyReply, expectedHost: string) =>
  typeof data.hostname === 'string' && data.hostname.toLowerCase() === expectedHost.toLowerCase();

/**
 * Verifies a reCAPTCHA v3 token for the `expectedAction` ('claim', 'report', 'name_request' or 'ddns_token'), solved on `expectedHost` (our own site, so a token farmed
 * on another site is refused). Fails closed: a missing secret, a network error or an unreadable reply all return
 * ok:false. `lowScore: true` is set only when everything else checked out and the score alone was under 0.5, so the
 * caller can offer the v2 checkbox.
 */
export async function verifyRecaptcha(
  token: string,
  ip: string | null,
  expectedHost: string,
  expectedAction: 'claim' | 'report' | 'name_request' | 'ddns_token',
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; score: number; lowScore?: true }> {
  const data = await siteVerify('RECAPTCHA_SECRET', token, ip, fetchImpl);
  if (!data) return { ...FAIL };
  const hasScore = typeof data.score === 'number';
  const score = hasScore ? (data.score as number) : 0;
  const genuine = data.success === true && data.action === expectedAction && hostMatches(data, expectedHost);
  if (genuine && score >= MIN_SCORE) return { ok: true, score };
  return genuine && hasScore ? { ok: false, score, lowScore: true } : { ok: false, score };
}

/** Verifies a reCAPTCHA v2 checkbox token solved on `expectedHost`. Same fail-closed rules as v3, with its own secret. */
export async function verifyRecaptchaV2(token: string, ip: string | null, expectedHost: string, fetchImpl: typeof fetch = fetch): Promise<{ ok: boolean }> {
  const data = await siteVerify('RECAPTCHA_V2_SECRET', token, ip, fetchImpl);
  return { ok: !!data && data.success === true && hostMatches(data, expectedHost) };
}
