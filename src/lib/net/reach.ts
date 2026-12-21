/**
 * Does a web server answer for a host? One HEAD request over https, then over http, each bounded by `timeoutMs`.
 * Any HTTP answer counts (even an error status); redirects are not followed. Shared by the scan cron
 * and the pod page's Check now. Never throws.
 */

/**
 * Why https failed, from the fetch error's code only. Error messages are never kept: they can echo URLs.
 * `name-mismatch`: the certificate is for another name (the host hasn't added the address yet). `untrusted`: no valid
 * certificate yet (self-signed or an incomplete chain). `refused`: nothing listening on 443.
 */
export const HTTPS_PROBLEMS = ['name-mismatch', 'expired', 'untrusted', 'timeout', 'refused', 'other'] as const;
export type HttpsProblem = (typeof HTTPS_PROBLEMS)[number];

/** `httpsProblem` is null when https answered. */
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
/** How far down `cause` to look: fetch wraps the socket or TLS error once or twice. */
const CAUSE_DEPTH = 4;

/** The reason for a failed https request: the first known code or timeout found on the error or its causes. */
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
      // Unreachable over this scheme (network error, TLS failure or timeout): note why for https, then try http.
      if (scheme === 'https') httpsProblem = httpsProblemOf(err);
    }
  }
  return { reaches: false, https: false, httpsProblem };
}
