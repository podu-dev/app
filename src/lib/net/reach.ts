export type Reach = { reaches: boolean; https: boolean };

export const REACH_TIMEOUT_MS = 5000;

export async function probe(host: string, f: typeof fetch = fetch, timeoutMs = REACH_TIMEOUT_MS): Promise<Reach> {
  for (const scheme of ['https', 'http'] as const) {
    try {
      await f(`${scheme}://${host}/`, { method: 'HEAD', redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
      return { reaches: true, https: scheme === 'https' };
    } catch {
    }
  }
  return { reaches: false, https: false };
}
