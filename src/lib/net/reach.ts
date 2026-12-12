export const HTTPS_PROBLEMS = ['name-mismatch', 'expired', 'untrusted', 'timeout', 'refused', 'other'] as const;
export type HttpsProblem = (typeof HTTPS_PROBLEMS)[number];

export type Reach = { reaches: boolean; https: boolean; httpsProblem: HttpsProblem | null };

export const REACH_TIMEOUT_MS = 5000;

const CODES: Record<string, HttpsProblem> = {
  ERR_TLS_CERT_ALTNAME_INVALID: 'name-mismatch',
  CERT_HAS_EXPIRED: 'expired',
  DEPTH_ZERO_SELF_SIGNED_CERT: 'untrusted',
  SELF_SIGNED_CERT_IN_CHAIN: 'untrusted',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'untrusted',
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: 'untrusted',
  ECONNREFUSED: 'refused',
  ECONNRESET: 'refused',
};
const CAUSE_DEPTH = 4;

export function httpsProblemOf(err: unknown): HttpsProblem {
  let e: unknown = err;
  for (let i = 0; i <= CAUSE_DEPTH && e && typeof e === 'object'; i++) {
    const { name, code, cause } = e as { name?: unknown; code?: unknown; cause?: unknown };
    if (name === 'AbortError' || name === 'TimeoutError') return 'timeout';
    if (typeof code === 'string' && Object.hasOwn(CODES, code)) return CODES[code];
    e = cause;
  }
  return 'other';
}

export async function probe(host: string, f: typeof fetch = fetch, timeoutMs = REACH_TIMEOUT_MS): Promise<Reach> {
  let httpsProblem: HttpsProblem | null = null;
  for (const scheme of ['https', 'http'] as const) {
    try {
      await f(`${scheme}://${host}/`, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
      return { reaches: true, https: scheme === 'https', httpsProblem };
    } catch (err) {
      if (scheme === 'https') httpsProblem = httpsProblemOf(err);
    }
  }
  return { reaches: false, https: false, httpsProblem };
}
