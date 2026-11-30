import type { PodRecords } from '@/lib/pods/records';

export const PROVIDER_MIN = 2;
export const PROVIDER_MAX = 60;
export const MX_NEEDS_SERVER = "Email (MX) records sit next to A records only. Point this pod at your server's IPv4 address first, then ask.";

export const onARecords = (p: { host: string | null; records: PodRecords }) => p.host === 'server' && (p.records['@']?.A?.length ?? 0) > 0;

export function checkProviderName(raw: string): { ok: true; provider: string } | { ok: false; error: string } {
  const provider = typeof raw === 'string' ? raw.trim() : '';
  const ok = provider.length >= PROVIDER_MIN && provider.length <= PROVIDER_MAX && !/\p{Cc}/u.test(provider);
  return ok ? { ok: true, provider } : { ok: false, error: `Name your email provider in ${PROVIDER_MIN} to ${PROVIDER_MAX} characters.` };
}
