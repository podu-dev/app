import { resolves, resolvesDelegated } from '@/lib/net/doh';
import { probe, type HttpsProblem } from '@/lib/net/reach';
import type { PodRecords } from './records';

const ZONE = 'podu.dev';
export const LIVE_CHECK_TIMEOUT_MS = 4000;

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
