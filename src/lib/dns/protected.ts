import { TECHNICAL_NAMES } from '@/lib/pods/reserved';
import { SHARED_LABELS } from '@/lib/pods/shared-presets';
import { PLATFORM_LABELS } from './platform-labels';
import { DnsError } from './types';

export { PLATFORM_LABELS };

export const DEFAULT_ZONE = 'podu.dev';

/**
 * Hand-made platform records (relative names) that Podu must never write or delete. The launch runbook's zone
 * export fills this list before the cutover to Spaceship. Empty until then.
 */
export const PLATFORM_RECORDS: readonly string[] = [];

/** A DKIM selector label: one DNS label (wider than DKIM_SELECTORS in txt-presets.ts, so stored names are always guarded). */
const SELECTOR_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

const canonicalName = (n: string) => n.trim().toLowerCase().replace(/\.$/, '');

/** True when Podu must never write or delete a record at this relative name. */
export function isProtectedName(relativeName: string, zone: string = DEFAULT_ZONE, platform: readonly string[] = PLATFORM_RECORDS): boolean {
  const name = canonicalName(relativeName);
  if (name === '' || name === '@' || name === canonicalName(zone)) return true;
  const labels = name.split('.');
  // Malformed names (empty labels) are never ours to touch.
  if (labels.some((l) => l === '')) return true;
  const podLabel = labels[labels.length - 1];
  if (PLATFORM_LABELS.has(podLabel) || TECHNICAL_NAMES.has(podLabel)) return true;
  // Wildcards are platform records wherever they sit.
  if (labels.includes('*')) return true;
  // `_domainkey` is podu.dev's own DKIM, except a pod's DKIM key name: exactly <selector>._domainkey.<pod>. Bare
  // `_dmarc` is caught above as a last label; `_dmarc.<pod>` is the pod's own DMARC record.
  if (labels.includes('_domainkey') && !(labels.length === 3 && labels[1] === '_domainkey' && SELECTOR_RE.test(labels[0]))) return true;
  return platform.some((p) => canonicalName(p) === name);
}

/** Throws before any network call. Runs even when the journal or a tag says Podu owns the record. */
export function assertNotProtected(relativeName: string, zone: string = DEFAULT_ZONE, platform: readonly string[] = PLATFORM_RECORDS): void {
  if (isProtectedName(relativeName, zone, platform)) throw new DnsError('Protected name', false);
}

/** True for the relative name of a shared verification set (a preset label such as `_vercel`), in any case. */
export function isSharedLabel(relativeName: string): boolean {
  return SHARED_LABELS.has(canonicalName(relativeName));
}

/**
 * The only way past the guard for a shared set: the exact relative name of a preset (`_vercel`), nothing under it and
 * nothing else. Pod writes still refuse these names (assertNotProtected). Throws before any network call.
 */
export function assertSharedLabel(relativeName: string): void {
  if (relativeName !== canonicalName(relativeName) || !SHARED_LABELS.has(relativeName)) throw new DnsError('Not a shared verification name', false);
}
