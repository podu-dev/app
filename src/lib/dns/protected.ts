import { TECHNICAL_NAMES } from '@/lib/pods/reserved';
import { SHARED_LABELS } from '@/lib/pods/shared-presets';
import { PLATFORM_LABELS } from './platform-labels';
import { DnsError } from './types';

export { PLATFORM_LABELS };

export const DEFAULT_ZONE = 'podu.dev';

export const PLATFORM_RECORDS: readonly string[] = [];

const SELECTOR_RE = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;

const canonicalName = (n: string) => n.trim().toLowerCase().replace(/\.$/, '');

export function isProtectedName(relativeName: string, zone: string = DEFAULT_ZONE, platform: readonly string[] = PLATFORM_RECORDS): boolean {
  const name = canonicalName(relativeName);
  if (name === '' || name === '@' || name === canonicalName(zone)) return true;
  const labels = name.split('.');
  if (labels.some((l) => l === '')) return true;
  const podLabel = labels[labels.length - 1];
  if (PLATFORM_LABELS.has(podLabel) || TECHNICAL_NAMES.has(podLabel)) return true;
  if (labels.includes('*')) return true;
  if (labels.includes('_domainkey') && !(labels.length === 3 && labels[1] === '_domainkey' && SELECTOR_RE.test(labels[0]))) return true;
  return platform.some((p) => canonicalName(p) === name);
}

export function assertNotProtected(relativeName: string, zone: string = DEFAULT_ZONE, platform: readonly string[] = PLATFORM_RECORDS): void {
  if (isProtectedName(relativeName, zone, platform)) throw new DnsError('Protected name', false);
}

export function isSharedLabel(relativeName: string): boolean {
  return SHARED_LABELS.has(canonicalName(relativeName));
}

export function assertSharedLabel(relativeName: string): void {
  if (relativeName !== canonicalName(relativeName) || !SHARED_LABELS.has(relativeName)) throw new DnsError('Not a shared verification name', false);
}
