import { mxValue, type PodRecords } from './records';

export type RecordRow = { name: string; type: string; value: string };

export function recordRowsOf(name: string, records: PodRecords): RecordRow[] {
  const rows: RecordRow[] = [];
  for (const [key, set] of Object.entries(records)) {
    const full = key === '@' ? name : `${key}.${name}`;
    if (set.CNAME) rows.push({ name: full, type: 'CNAME', value: set.CNAME });
    for (const value of set.A ?? []) rows.push({ name: full, type: 'A', value });
    for (const m of set.MX ?? []) rows.push({ name: full, type: 'MX', value: mxValue(m) });
    for (const type of ['NS', 'TXT'] as const) {
      for (const value of set[type] ?? []) rows.push({ name: full, type, value });
    }
  }
  return rows;
}
