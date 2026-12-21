/**
 * Check now on the pod page: the scan cron's two checks for one pod, on demand. A DoH resolve of the pod's address and
 * a HEAD request to it (https first, then http). Read-only: nothing is stored, so it never fights the scan cron's
 * schedule, broken-since dates or mails. Own nameservers: the NS answer only, no web request (as the scan does).
 */
import { resolves, resolvesDelegated } from '@/lib/net/doh';
import { probe, type HttpsProblem } from '@/lib/net/reach';
import type { PodRecords } from './records';

const ZONE = 'podu.dev';
/** Per DoH query and per HEAD attempt: at most two of each in a row, so a check ends within about 8 s. */
export const LIVE_CHECK_TIMEOUT_MS = 4000;

/**
 * `reaches` and `https` are null for a pod on its own nameservers (not checked). `httpsProblem` says why https failed
 * (null when it answered or wasn't checked): a reason code only, never the error's message.
 */
export type LiveCheck = { resolves: boolean; reaches: boolean | null; https: boolean | null; httpsProblem: HttpsProblem | null; at: string };
export type LiveCheckOptions = { fetch?: typeof fetch; now?: () => Date; timeoutMs?: number };

export async function liveCheck(pod: { name: string; records: PodRecords }, opts: LiveCheckOptions = {}): Promise<LiveCheck> {
  const f = opts.fetch ?? fetch;
  const ms = opts.timeoutMs ?? LIVE_CHECK_TIMEOUT_MS;
  const host = `${pod.name}.${ZONE}`;
  const delegated = Boolean(pod.records['@']?.NS?.length);
  const [resolved, reach] = await Promise.all([
    delegated ? resolvesDelegated(host, f, ms) : resolves(host, f, ms),
    delegated ? Promise.resolve(null) : probe(host, f, ms),
  ]);
  const at = (opts.now ?? (() => new Date()))().toISOString();
  return { resolves: resolved, reaches: reach?.reaches ?? null, https: reach?.https ?? null, httpsProblem: reach?.httpsProblem ?? null, at };
}
