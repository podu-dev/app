import { createHash } from 'node:crypto';
import { asc, getTableColumns, inArray, sql, type SQL } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import type { Db } from '@/db/client';
import { announcements, dnsRecords, mxRequests, nameRequests, nsRequests, pods, providerAccounts, reservedNames, sharedTxt, transparencyCounts, users } from '@/db/schema';

export const BACKUP_SHAPE_VERSION = 7;
export const READABLE_SHAPE_VERSIONS: readonly number[] = [4, 5, 6, 7];

export const BACKUP_TABLE_NAMES = [
  'users',
  'provider_accounts',
  'reserved_names',
  'pods',
  'name_requests',
  'ns_requests',
  'mx_requests',
  'shared_txt',
  'dns_records',
  'announcements',
  'transparency_counts',
] as const;
export type BackupTableName = (typeof BACKUP_TABLE_NAMES)[number];

export type BackupTableDef = {
  name: BackupTableName;
  table: PgTable;
  columns: Record<string, PgColumn>;
  where?: SQL;
  orderBy: PgColumn | readonly PgColumn[];
  serial: boolean;
  since?: number;
  seeded?: boolean;
  fillWhenAbsent?: SQL;
  fieldsSince?: Record<string, number>;
};

const KEPT_REQUESTS: ('open' | 'approved')[] = ['open', 'approved'];
const without = (columns: Record<string, PgColumn>, ...fields: string[]) =>
  Object.fromEntries(Object.entries(columns).filter(([field]) => !fields.includes(field))) as Record<string, PgColumn>;
const podColumns = without(getTableColumns(pods), 'lastScan', 'aiCheck', 'retargetedAt', 'pointSeq');
const announcementColumns = without(getTableColumns(announcements), 'createdBy', 'updatedBy');

const githubAccountsFromUsers = sql`insert into ${providerAccounts} (user_id, provider, provider_account_id, login, account_created_at, last_login_at)
  select id, 'github', id::text, login, gh_created_at, last_login_at from ${users} order by ${users.id} on conflict do nothing`;

export const BACKUP_TABLES: readonly BackupTableDef[] = [
  { name: 'users', table: users, columns: getTableColumns(users), orderBy: users.id, serial: false, fieldsSince: { emailVerified: 7 } },
  {
    name: 'provider_accounts',
    table: providerAccounts,
    columns: getTableColumns(providerAccounts),
    orderBy: providerAccounts.id,
    serial: true,
    since: 6,
    fillWhenAbsent: githubAccountsFromUsers,
  },
  { name: 'reserved_names', table: reservedNames, columns: getTableColumns(reservedNames), orderBy: reservedNames.name, serial: false },
  { name: 'pods', table: pods, columns: podColumns, orderBy: pods.id, serial: true },
  { name: 'name_requests', table: nameRequests, columns: getTableColumns(nameRequests), where: inArray(nameRequests.status, KEPT_REQUESTS), orderBy: nameRequests.id, serial: true },
  { name: 'ns_requests', table: nsRequests, columns: getTableColumns(nsRequests), where: inArray(nsRequests.status, KEPT_REQUESTS), orderBy: nsRequests.id, serial: true },
  { name: 'mx_requests', table: mxRequests, columns: getTableColumns(mxRequests), where: inArray(mxRequests.status, KEPT_REQUESTS), orderBy: mxRequests.id, serial: true },
  { name: 'shared_txt', table: sharedTxt, columns: getTableColumns(sharedTxt), orderBy: sharedTxt.id, serial: true },
  { name: 'dns_records', table: dnsRecords, columns: getTableColumns(dnsRecords), orderBy: dnsRecords.id, serial: true },
  { name: 'announcements', table: announcements, columns: announcementColumns, orderBy: announcements.id, serial: true, since: 5, seeded: true },
  {
    name: 'transparency_counts',
    table: transparencyCounts,
    columns: getTableColumns(transparencyCounts),
    orderBy: [transparencyCounts.month, transparencyCounts.action, transparencyCounts.reason],
    serial: false,
    since: 5,
  },
];

export const tablesOfVersion = (version: number): readonly BackupTableDef[] => BACKUP_TABLES.filter((d) => (d.since ?? 1) <= version);

export const fieldsOfVersion = (def: BackupTableDef, version: number): string[] =>
  Object.keys(def.columns).filter((f) => (def.fieldsSince?.[f] ?? 1) <= version);

const orderOf = (def: BackupTableDef) => (Array.isArray(def.orderBy) ? def.orderBy : [def.orderBy as PgColumn]).map((c) => asc(c));

export type SnapshotRow = Record<string, unknown>;
export type SnapshotData = Record<BackupTableName, SnapshotRow[]>;

export const rowsOf = <T>(r: unknown): T[] => (Array.isArray(r) ? (r as T[]) : ((r as { rows?: T[] }).rows ?? []));

export async function readSnapshot(db: Db): Promise<SnapshotData> {
  return db.transaction(
    async (tx) => {
      const [mode] = rowsOf<{ iso: string; ro: string }>(
        await tx.execute(sql`select current_setting('transaction_isolation') as iso, current_setting('transaction_read_only') as ro`),
      );
      if (mode?.iso !== 'repeatable read' || mode?.ro !== 'on') throw new Error('Backup read is not a read-only repeatable read transaction');
      const out = {} as SnapshotData;
      for (const def of BACKUP_TABLES) {
        const q = tx.select(def.columns).from(def.table);
        const rows = await (def.where ? q.where(def.where) : q).orderBy(...orderOf(def));
        out[def.name] = rows as SnapshotRow[];
      }
      return out;
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

export const CHUNK_ROWS = 500;
export const CHUNK_BYTES = 256 * 1024;

export type Chunk = { tbl: BackupTableName; seq: number; rows: number; sha256: string; data: string };

export const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

export function chunkRows(tbl: BackupTableName, rows: SnapshotRow[], maxRows = CHUNK_ROWS, maxBytes = CHUNK_BYTES): Chunk[] {
  const out: Chunk[] = [];
  let parts: string[] = [];
  let bytes = 2;
  const flush = () => {
    if (parts.length === 0) return;
    const data = `[${parts.join(',')}]`;
    out.push({ tbl, seq: out.length, rows: parts.length, sha256: sha256(data), data });
    parts = [];
    bytes = 2;
  };
  for (const row of rows) {
    const json = JSON.stringify(row);
    const size = Buffer.byteLength(json, 'utf8') + (parts.length ? 1 : 0);
    if (parts.length && (parts.length >= maxRows || bytes + size > maxBytes)) flush();
    parts.push(json);
    bytes += Buffer.byteLength(json, 'utf8') + (parts.length > 1 ? 1 : 0);
  }
  flush();
  return out;
}

export function snapshotDigest(chunks: Pick<Chunk, 'tbl' | 'seq' | 'rows' | 'sha256'>[]): string {
  const order = new Map(BACKUP_TABLE_NAMES.map((n, i) => [n as string, i]));
  const sorted = [...chunks].sort((a, b) => (order.get(a.tbl)! - order.get(b.tbl)!) || a.seq - b.seq);
  return sha256(sorted.map((c) => `${c.tbl}\t${c.seq}\t${c.rows}\t${c.sha256}\n`).join(''));
}
