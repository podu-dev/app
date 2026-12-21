import { CHECKER } from '@/content/site/home/checker-copy';

/**
 * The claim form's name check: what /api/claim/check answered, validated at the boundary. The same answer shapes and wording
 * as the public site's checker (CHECKER, exported for www by `npm run site:content`).
 */

export const NETWORK_ERROR = CHECKER.networkError;

export type Result =
  | { kind: 'idle' }
  | { kind: 'free' | 'taken'; name: string }
  | { kind: 'request'; name: string; message: string }
  | { kind: 'reserved' | 'invalid' | 'error'; message: string };

/** Lower-case and keep only what a pod name can hold. */
export const normaliseName = (raw: string) => raw.toLowerCase().replace(/[^a-z0-9-]/g, '');

const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

/** Validates the name check response; anything unexpected reads as an error. */
export function toResult(name: string, ok: boolean, body: unknown): Result {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  if (!ok) return { kind: 'error', message: str(b.error) ?? NETWORK_ERROR };
  if (b.status === 'free' || b.status === 'taken') return { kind: b.status, name };
  const message = str(b.message);
  if (b.status === 'request' && message) return { kind: 'request', name, message };
  if ((b.status === 'reserved' || b.status === 'invalid') && message) return { kind: b.status, message };
  return { kind: 'error', message: NETWORK_ERROR };
}
