import { createHash } from 'node:crypto';
import { asc, getTableColumns, inArray, sql, type SQL } from 'drizzle-orm';
import type { PgColumn, PgTable } from 'drizzle-orm/pg-core';
import type { Db } from '@/db/client';
import { announcements, dnsRecords, mxRequests, nameRequests, nsRequests, pods, providerAccounts, reservedNames, sharedTxt, transparencyCounts, users } from '@/db/schema';

/**
 * What the nightly backup copies (Privacy Policy "Backups"): accounts (with ban state and personal
 * pod limits) and the sign-in accounts linked to them, pods with their records and takedown state, open and approved
 * requests, plus what a restore needs to work: the pods' shared verification values, the DNS write journal (without it
 * Podu may not touch the records it created) and the owner's reserved-name overrides, the announcements (without the
 * admins' logins) and the monthly takedown and release counts. Never the audit log, rate limits, abuse reports, scan
 * results (pods.last_scan, pods.ai_check, pods.retargeted_at), the AI check spend (ai_usage), automatic IP update tokens (pod_ddns_tokens: after a restore owners make new
 * ones), decided-and-rejected
 * requests or anything holding an IP. Never the admins table or admin
 * sessions either: who may open Admin is set by hand in the database only, so no backup can carry it and no restore can
 * grant it (after a restore the owner adds the admins rows again by hand).
 *
 * The data shape: rows keyed by the schema's field names, timestamps as ISO strings. Bump BACKUP_SHAPE_VERSION when it
 * changes (a column added to or dropped from a table below, or a table added); restore refuses any version it can't
 * read (READABLE_SHAPE_VERSIONS).
 */
// 2: pods reserved lifecycle columns (migration 0008); 3: users.notify_health (0009); 4: reserved_names.category (0010);
// 5: the announcements (0012) and transparency_counts (0011) tables; 6: provider_accounts (0013); 7: users.email_verified
// (0014). Versions 5 and 6 only added tables, so older days still restore: the tables they lack are restored as they are
// in the target, or filled the way the migration filled them (see BackupTableDef.since and fillWhenAbsent). Version 7
// added a column with a safe default: older days restore it as the default (BackupTableDef.fieldsSince).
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
  /** Field name → column, exactly the fields a snapshot row carries. */
  columns: Record<string, PgColumn>;
  where?: SQL;
  /** Row order: one column, or several for a composite key. */
  orderBy: PgColumn | readonly PgColumn[];
  /** True when `id` is a bigserial whose sequence a restore must move past the restored ids. */
  serial: boolean;
  /** The data shape version that added the table; days written before it don't carry it. */
  since?: number;
  /**
   * The migrations insert rows into this table, so a freshly migrated target is not empty. A restore doesn't count
   * those rows as "not empty" and replaces them with the day's rows (a day without the table keeps them).
   */
  seeded?: boolean;
  /**
   * For a table newer than the day: fills it from the restored rows instead (run after every table is written). The
   * restore's count check then compares with what the fill wrote.
   */
  fillWhenAbsent?: SQL;
  /**
   * Fields added after the table, by the data shape version that added them. A day older than that doesn't carry the
   * field; the restore leaves it out, so the column gets its default.
   */
  fieldsSince?: Record<string, number>;
};

const KEPT_REQUESTS: ('open' | 'approved')[] = ['open', 'approved'];
/**
 * Scan results are not backed up (the next scan writes them again): the health and Safe Browsing result, the AI page
 * check and the date that makes a changed pod due for a fresh scan. A restored pod is simply scanned again. point_seq
 * only tells two saves in flight apart, so it is not backed up either (a restored pod starts at 0).
 */
const without = (columns: Record<string, PgColumn>, ...fields: string[]) =>
  Object.fromEntries(Object.entries(columns).filter(([field]) => !fields.includes(field))) as Record<string, PgColumn>;
const podColumns = without(getTableColumns(pods), 'lastScan', 'aiCheck', 'retargetedAt', 'pointSeq');
/** Who wrote or edited an announcement is an admin's login: not backed up (a restored row has none). */
const announcementColumns = without(getTableColumns(announcements), 'createdBy', 'updatedBy');

/**
 * Every user in a day written before provider_accounts existed signed in with GitHub, and users.id is that GitHub id:
 * the same rows migration 0013 added for the users it found.
 */
const githubAccountsFromUsers = sql`insert into ${providerAccounts} (user_id, provider, provider_account_id, login, account_created_at, last_login_at)
  select id, 'github', id::text, login, gh_created_at, last_login_at from ${users} order by ${users.id} on conflict do nothing`;

/** In foreign-key order: a table only references tables before it. */
export const BACKUP_TABLES: readonly BackupTableDef[] = [
  // An older day restores email_verified as false (the migration's value): those emails then link nothing until their
  // own first sign-in account confirms them again.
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

/** The tables a day of the given data shape version carries. */
export const tablesOfVersion = (version: number): readonly BackupTableDef[] => BACKUP_TABLES.filter((d) => (d.since ?? 1) <= version);

/** The fields a row of this table carries in a day of the given data shape version. */
export const fieldsOfVersion = (def: BackupTableDef, version: number): string[] =>
  Object.keys(def.columns).filter((f) => (def.fieldsSince?.[f] ?? 1) <= version);

const orderOf = (def: BackupTableDef) => (Array.isArray(def.orderBy) ? def.orderBy : [def.orderBy as PgColumn]).map((c) => asc(c));

export type SnapshotRow = Record<string, unknown>;
export type SnapshotData = Record<BackupTableName, SnapshotRow[]>;

/** Rows of a raw `execute`: postgres-js returns an array, PGlite an object with `rows`. */
export const rowsOf = <T>(r: unknown): T[] => (Array.isArray(r) ? (r as T[]) : ((r as { rows?: T[] }).rows ?? []));

/**
 * Reads every backed-up table in ONE read-only REPEATABLE READ transaction, so the copy is a single consistent
 * picture (a pod is never copied without its owner, nor a request without its pod). Refuses to read if the driver did
 * not actually open the transaction that way. Dates stay Date objects here; chunking writes them as ISO strings.
 */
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

/** Chunk bounds: at most this many rows, and at most this many bytes of JSON (a single larger row gets its own chunk). */
export const CHUNK_ROWS = 500;
export const CHUNK_BYTES = 256 * 1024;

export type Chunk = { tbl: BackupTableName; seq: number; rows: number; sha256: string; data: string };

export const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

/** A table's rows as JSON-array chunks, seq 0, 1, ... in row order. No rows → no chunks. */
export function chunkRows(tbl: BackupTableName, rows: SnapshotRow[], maxRows = CHUNK_ROWS, maxBytes = CHUNK_BYTES): Chunk[] {
  const out: Chunk[] = [];
  let parts: string[] = [];
  let bytes = 2; // the brackets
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

/** The snapshot's checksum: every chunk's table, seq, row count and hash, in table order then seq. */
export function snapshotDigest(chunks: Pick<Chunk, 'tbl' | 'seq' | 'rows' | 'sha256'>[]): string {
  const order = new Map(BACKUP_TABLE_NAMES.map((n, i) => [n as string, i]));
  const sorted = [...chunks].sort((a, b) => (order.get(a.tbl)! - order.get(b.tbl)!) || a.seq - b.seq);
  return sha256(sorted.map((c) => `${c.tbl}\t${c.seq}\t${c.rows}\t${c.sha256}\n`).join(''));
}
