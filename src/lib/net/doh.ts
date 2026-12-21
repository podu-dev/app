/**
 * DNS over HTTPS (Cloudflare's JSON API). Used to catch typos in host names a user gives us, such as nameservers,
 * and by the cron scan. Generic on purpose: callers validate the host name first; this only answers
 * "does it have an answer?".
 */

const ENDPOINT = 'https://cloudflare-dns.com/dns-query';
const TIMEOUT_MS = 5000;
const RR_TYPE = { A: 1, NS: 2, SOA: 6, AAAA: 28 } as const;
type RrType = keyof typeof RR_TYPE;

type Answer = { type?: unknown };

/** True when `type` has at least one answer of that type. Any failure (network, HTTP, timeout, odd body) is false. */
async function hasAnswer(host: string, type: RrType, fetchImpl: typeof fetch, timeoutMs: number): Promise<boolean> {
  const url = `${ENDPOINT}?${new URLSearchParams({ name: host, type })}`;
  try {
    const res = await fetchImpl(url, { headers: { accept: 'application/dns-json' }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return false;
    const body: unknown = await res.json();
    if (!body || typeof body !== 'object') return false;
    const { Status, Answer } = body as { Status?: unknown; Answer?: unknown };
    if (Status !== 0 || !Array.isArray(Answer)) return false;
    return Answer.some((a: Answer) => a !== null && typeof a === 'object' && a.type === RR_TYPE[type]);
  } catch (e) {
    // Only the error class: a fetch message can echo the URL.
    console.error('DNS lookup failed', e instanceof Error ? e.name : 'unknown error');
    return false;
  }
}

const askable = (host: string) => Boolean(host) && host.length <= 253;

/** True when `host` has an A record, or failing that an AAAA record. Never throws; 5 s timeout per query by default. */
export async function resolves(host: string, fetchImpl: typeof fetch = fetch, timeoutMs = TIMEOUT_MS): Promise<boolean> {
  if (!askable(host)) return false;
  return (await hasAnswer(host, 'A', fetchImpl, timeoutMs)) || (await hasAnswer(host, 'AAAA', fetchImpl, timeoutMs));
}

/**
 * For a delegated (NS) pod: true when the name has an NS answer, or failing that an SOA answer, with status NOERROR.
 * A lame delegation (SERVFAIL) or NXDOMAIN is false. Never throws; 5 s timeout per query by default.
 */
export async function resolvesDelegated(host: string, fetchImpl: typeof fetch = fetch, timeoutMs = TIMEOUT_MS): Promise<boolean> {
  if (!askable(host)) return false;
  return (await hasAnswer(host, 'NS', fetchImpl, timeoutMs)) || (await hasAnswer(host, 'SOA', fetchImpl, timeoutMs));
}
