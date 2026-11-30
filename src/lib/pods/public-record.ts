import type { KnownProvider } from '@/lib/account/provider-login';

export const PUBLIC_RECORD_STATUSES: readonly string[] = ['reserved', 'active', 'broken', 'pending'];

export type PublicRecordSource = { name: string; login: string; provider?: KnownProvider | null; status: string; records: unknown; createdAt: Date };

export function publicRecord(r: PublicRecordSource, verification: { name: string; value: string }[]): Record<string, unknown> {
  const claimed = r.createdAt.toISOString().slice(0, 10);
  const owner = { [r.provider ?? 'github']: r.login };
  const record = r.status === 'reserved'
    ? { name: r.name, owner, status: 'reserved', records: r.records, claimed }
    : { name: r.name, owner, records: r.records, claimed };
  return verification.length ? { ...record, verification } : record;
}
