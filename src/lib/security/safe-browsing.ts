const ENDPOINT = 'https://safebrowsing.googleapis.com/v4/threatMatches:find';
const TIMEOUT_MS = 8000;

/**
 * True when Google Safe Browsing flags https://<target>/ or http://<target>/. Fails open: a missing key,
 * a network error or a bad reply return false (logged without the key), so a Google outage can't block claims.
 */
export async function isUnsafeUrl(target: string, fetchImpl: typeof fetch = fetch): Promise<boolean> {
  const key = process.env.SAFE_BROWSING_KEY;
  if (!key) {
    console.error('Safe Browsing is not configured (SAFE_BROWSING_KEY missing)');
    return false;
  }
  // An IPv6 literal must be bracketed to form a URL (https://[2001:db8::1]/).
  const host = target.includes(':') ? `[${target}]` : target;
  const body = {
    client: { clientId: 'podu', clientVersion: '1.0.0' },
    threatInfo: {
      threatTypes: ['MALWARE', 'SOCIAL_ENGINEERING', 'UNWANTED_SOFTWARE', 'POTENTIALLY_HARMFUL_APPLICATION'],
      platformTypes: ['ANY_PLATFORM'],
      threatEntryTypes: ['URL'],
      threatEntries: [{ url: `https://${host}/` }, { url: `http://${host}/` }],
    },
  };
  try {
    // The key goes in a header, not the query string, so it never lands in URL logs.
    const res = await fetchImpl(ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as { matches?: unknown[] };
    return Array.isArray(data.matches) && data.matches.length > 0;
  } catch (e) {
    console.error('Safe Browsing check failed, allowing', e instanceof Error ? e.name : 'unknown error');
    return false;
  }
}
