import type { PodRecords } from '@/lib/pods/records';
import type { PublicPod } from '@/lib/pods/queries';

export type LookupRow = { name: string; type: string; value: string };

/** One display string per record value. Structured values (an MX priority and host) read in field order. */
function show(v: unknown): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  if (v && typeof v === 'object') return Object.values(v).map(show).filter(Boolean).join(' ');
  return '';
}

/**
 * Every record in the pod's JSON as name/type/value rows, in the order the JSON holds them. Generic over the
 * record type, so a new type (MX) shows up here without a code change.
 */
export function lookupRows(name: string, records: PodRecords): LookupRow[] {
  const rows: LookupRow[] = [];
  for (const [key, set] of Object.entries(records)) {
    const full = key === '@' ? name : `${key}.${name}`;
    for (const [type, val] of Object.entries(set ?? {})) {
      for (const v of Array.isArray(val) ? val : [val]) {
        const value = show(v);
        if (value) rows.push({ name: full, type, value });
      }
    }
  }
  return rows;
}

/** "Points at" holds where the pod name leads (CNAME, A, MX, NS); its TXT values sit with the other records. */
export const pointsAt = (podName: string, r: LookupRow): boolean => r.name === podName && r.type !== 'TXT';

/** The pod's values in shared verification sets, such as `_vercel.podu.dev`, as TXT rows with their full name. */
export const verificationRows = (verification: PublicPod['verification']): LookupRow[] =>
  verification.map((v) => ({ name: v.name, type: 'TXT', value: v.value }));
