export type ApiReply = { ok: boolean; status: number; error: string | null; body: Record<string, unknown> };

export const GENERIC_ERROR = 'Something went wrong. Please try again.';
export const NETWORK_ERROR = "We couldn't reach Podu. Check your connection and try again.";

export async function sendJson(url: string, method: 'POST' | 'PATCH' | 'DELETE', payload: unknown): Promise<ApiReply> {
  let res: Response;
  try {
    res = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  } catch {
    return { ok: false, status: 0, error: NETWORK_ERROR, body: {} };
  }
  const raw: unknown = await res.json().catch(() => null);
  const body = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  if (res.ok) return { ok: true, status: res.status, error: null, body };
  const error = typeof body.error === 'string' && body.error ? body.error : GENERIC_ERROR;
  return { ok: false, status: res.status, error, body };
}
