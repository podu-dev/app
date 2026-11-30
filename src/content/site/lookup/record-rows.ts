import type { PodRecords } from '@/lib/pods/records';
import type { PublicPod } from '@/lib/pods/queries';

export type LookupRow = { name: string; type: string; value: string };

function show(v: unknown): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  if (v && typeof v === 'object') return Object.values(v).map(show).filter(Boolean).join(' ');
  return '';
}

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

export const pointsAt = (podName: string, r: LookupRow): boolean => r.name === podName && r.type !== 'TXT';

export const verificationRows = (verification: PublicPod['verification']): LookupRow[] =>
  verification.map((v) => ({ name: v.name, type: 'TXT', value: v.value }));
