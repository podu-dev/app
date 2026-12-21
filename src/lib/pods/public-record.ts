import type { KnownProvider } from '@/lib/account/provider-login';

/** The pod statuses that have a public record (a taken-down or releasing pod has none). */
export const PUBLIC_RECORD_STATUSES: readonly string[] = ['reserved', 'active', 'broken', 'pending'];

/**
 * `login` and `provider` are the owner's first sign-in account (the one users.login comes from). No provider means a
 * user from before sign-in accounts were stored, who signed in with GitHub.
 */
export type PublicRecordSource = { name: string; login: string; provider?: KnownProvider | null; status: string; records: unknown; createdAt: Date };

/**
 * A pod's public record as data, shown on its pod page: name, owner login keyed by its provider ({ "github": "alice" }
 * or { "gitlab": "alice" }), records, claim date, and shared
 * verification values only when it has any. Nothing else: no host, as Look up doesn't show one. A reserved pod
 * (claimed, not pointed yet) has its stored records (only `_x` TXT names, which are live in DNS) and
 * `"status": "reserved"`, the only record with a status.
 */
export function publicRecord(r: PublicRecordSource, verification: { name: string; value: string }[]): Record<string, unknown> {
  const claimed = r.createdAt.toISOString().slice(0, 10);
  const owner = { [r.provider ?? 'github']: r.login };
  const record = r.status === 'reserved'
    ? { name: r.name, owner, status: 'reserved', records: r.records, claimed }
    : { name: r.name, owner, records: r.records, claimed };
  return verification.length ? { ...record, verification } : record;
}
