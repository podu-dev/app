import { getTableColumns, getTableName, is, sql } from 'drizzle-orm';
import { PgTimestamp, type PgTable } from 'drizzle-orm/pg-core';
import type { Db } from '@/db/client';
import { sharedTxtSync, USER_LOCAL_ID_START, users } from '@/db/schema';
import { SQL } from './sql';
import type { BackupRow, BackupStore } from './store';
import { BACKUP_TABLES, fieldsOfVersion, READABLE_SHAPE_VERSIONS, rowsOf, sha256, snapshotDigest, tablesOfVersion, type BackupTableDef, type BackupTableName, type SnapshotRow } from './tables';

/**
 * Restore of one backup day into an EMPTY Postgres that already has the app's schema (migrations applied). Used by
 * scripts/restore-from-turso.mts; the store and the database are passed in, so tests run it on PGlite and a fake.
 * It only reads the tables in BACKUP_TABLES and only writes those and the shared-set sync state: never the admins table
 * or admin sessions, whatever the store holds. It never deletes a user either: the target's users table must be empty,
 * so a target with an admins row (which needs its user) is refused as not empty and keeps that row.
 */
export type RefusalCode = 'bad-day' | 'missing' | 'incomplete' | 'version' | 'corrupt' | 'schema' | 'not-empty';

export class RestoreRefused extends Error {
  readonly code: RefusalCode;
  readonly items: string[];
  constructor(code: RefusalCode, message: string, items: string[] = []) {
    super(message);
    this.name = 'RestoreRefused';
    this.code = code;
    this.items = items;
  }
}

export type SnapshotInfo = {
  day: string;
  status: string;
  schemaVersion: number;
  startedAt: string;
  finishedAt: string | null;
  counts: Record<string, number> | null;
};

export type BackupCountsByTable = Record<BackupTableName, number>;
/**
 * One checked day. `counts` and `tables` cover every table this code backs up; a table the day's version did not carry
 * reads as 0 and [] and is missing from `carried`.
 */
export type LoadedSnapshot = {
  day: string;
  schemaVersion: number;
  sha256: string;
  counts: BackupCountsByTable;
  tables: Record<BackupTableName, SnapshotRow[]>;
  carried: BackupTableName[];
};

/** A backup day: YYYY-MM-DD with a real month and day number. */
export const DAY_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const PAGE = 20;
const INSERT_ROWS = 500;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The stored counts: exactly one count per table the day carries. */
function parseCounts(text: unknown, names: readonly string[]): Record<string, number> | null {
  if (typeof text !== 'string') return null;
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(raw)) return null;
  const keys = Object.keys(raw).sort();
  if (keys.join() !== [...names].sort().join()) return null;
  for (const n of Object.values(raw)) if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) return null;
  return raw as Record<string, number>;
}

const infoOf = (r: BackupRow): SnapshotInfo => {
  let counts: Record<string, number> | null = null;
  try {
    counts = typeof r.counts === 'string' ? (JSON.parse(r.counts) as Record<string, number>) : null;
  } catch {
    counts = null;
  }
  return {
    day: String(r.day),
    status: String(r.status),
    schemaVersion: Number(r.schema_version),
    startedAt: String(r.started_at),
    finishedAt: r.finished_at === null ? null : String(r.finished_at),
    counts,
  };
};

/** Every day in the store, oldest first, with its status and row counts. */
export async function listSnapshots(store: BackupStore): Promise<SnapshotInfo[]> {
  return (await store.execute({ sql: SQL.listSnapshots, args: [] })).rows.map(infoOf);
}

/**
 * A stored row back to insertable values: exactly the table's fields for the day's data shape version, timestamps as
 * Dates. A field newer than the day is left out, so its column gets its default.
 */
export function revive(def: BackupTableDef, row: unknown, version: number): SnapshotRow {
  const fields = fieldsOfVersion(def, version);
  if (!isObject(row) || Object.keys(row).sort().join() !== [...fields].sort().join()) throw new RestoreRefused('corrupt', `A ${def.name} row does not have the expected fields`);
  const out: SnapshotRow = {};
  for (const f of fields) {
    const v = row[f];
    if (is(def.columns[f], PgTimestamp) && v !== null) {
      const d = typeof v === 'string' ? new Date(v) : null;
      if (!d || Number.isNaN(d.getTime())) throw new RestoreRefused('corrupt', `A ${def.name} row has a bad timestamp`);
      out[f] = d;
    } else out[f] = v;
  }
  return out;
}

/**
 * Reads and checks one complete day: it exists, is complete, has a data shape this code reads, every chunk's hash and
 * row count match, the chunks run 0..n without gaps, the row totals match the stored counts and the whole set matches
 * the stored checksum. Anything else → RestoreRefused. Tables newer than the day's version come back empty.
 */
export async function loadSnapshot(store: BackupStore, day: string): Promise<LoadedSnapshot> {
  if (!DAY_RE.test(day)) throw new RestoreRefused('bad-day', 'The day must be YYYY-MM-DD');
  const [row] = (await store.execute({ sql: SQL.getSnapshot, args: [day] })).rows;
  if (!row) throw new RestoreRefused('missing', `No backup for ${day}`);
  if (row.status !== 'complete') throw new RestoreRefused('incomplete', `The backup for ${day} is not complete`);
  const version = Number(row.schema_version);
  if (!READABLE_SHAPE_VERSIONS.includes(version)) {
    throw new RestoreRefused('version', `The backup for ${day} has data shape version ${String(row.schema_version)}; this code reads versions ${READABLE_SHAPE_VERSIONS.join(', ')}`);
  }
  const carried = tablesOfVersion(version);
  const counts = parseCounts(row.counts, carried.map((d) => d.name));
  if (!counts || typeof row.sha256 !== 'string') throw new RestoreRefused('corrupt', `The backup for ${day} has no valid counts or checksum`);

  const tables = Object.fromEntries(BACKUP_TABLES.map((d) => [d.name, []])) as unknown as Record<BackupTableName, SnapshotRow[]>;
  const seen: { tbl: BackupTableName; seq: number; rows: number; sha256: string }[] = [];
  for (const def of carried) {
    const rows: SnapshotRow[] = [];
    let next = 0;
    for (;;) {
      const page = (await store.execute({ sql: SQL.readChunks, args: [day, def.name, next, PAGE] })).rows;
      for (const c of page) {
        if (Number(c.seq) !== next) throw new RestoreRefused('corrupt', `The ${def.name} chunks of ${day} have a gap`);
        const data = c.data;
        if (typeof data !== 'string' || sha256(data) !== c.sha256) throw new RestoreRefused('corrupt', `A ${def.name} chunk of ${day} fails its checksum`);
        let parsed: unknown;
        try {
          parsed = JSON.parse(data);
        } catch {
          throw new RestoreRefused('corrupt', `A ${def.name} chunk of ${day} is not valid JSON`);
        }
        if (!Array.isArray(parsed) || parsed.length !== Number(c.rows)) throw new RestoreRefused('corrupt', `A ${def.name} chunk of ${day} has the wrong row count`);
        for (const r of parsed) rows.push(revive(def, r, version));
        seen.push({ tbl: def.name, seq: next, rows: parsed.length, sha256: String(c.sha256) });
        next++;
      }
      if (page.length < PAGE) break;
    }
    if (rows.length !== counts[def.name]) throw new RestoreRefused('corrupt', `The ${def.name} rows of ${day} do not match the stored count`);
    tables[def.name] = rows;
  }
  if (snapshotDigest(seen) !== row.sha256) throw new RestoreRefused('corrupt', `The backup for ${day} does not match its checksum`);
  const allCounts = Object.fromEntries(BACKUP_TABLES.map((d) => [d.name, counts[d.name] ?? 0])) as BackupCountsByTable;
  return { day, schemaVersion: version, sha256: row.sha256, counts: allCounts, tables, carried: carried.map((d) => d.name) };
}

/** Tables a restore writes: the backed-up ones and the shared-set sync state it rebuilds. */
const TARGET_TABLES: { name: string; table: PgTable; columns: string[]; seeded?: boolean }[] = [
  ...BACKUP_TABLES.map((d) => ({ name: d.name, table: d.table, columns: Object.values(d.columns).map((c) => c.name), seeded: d.seeded })),
  { name: getTableName(sharedTxtSync), table: sharedTxtSync, columns: Object.values(getTableColumns(sharedTxtSync)).map((c) => c.name) },
];

type Writer = Pick<Db, 'execute' | 'select'>;

/**
 * What stops a restore into `db`: tables or columns missing (migrations not applied), and tables that hold rows.
 * Tables the migrations seed (announcements) don't count: the restore replaces their rows.
 */
export async function checkTarget(db: Writer): Promise<{ missing: string[]; notEmpty: string[] }> {
  const names = TARGET_TABLES.map((t) => t.name);
  const present = rowsOf<{ table_name: string; column_name: string }>(
    await db.execute(sql`select table_name, column_name from information_schema.columns where table_schema = 'public' and table_name in (${sql.join(names.map((n) => sql`${n}`), sql`, `)})`),
  );
  const have = new Set(present.map((r) => `${r.table_name}.${r.column_name}`));
  const missing: string[] = [];
  const notEmpty: string[] = [];
  for (const t of TARGET_TABLES) {
    const gone = t.columns.filter((c) => !have.has(`${t.name}.${c}`));
    if (gone.length === t.columns.length) missing.push(t.name);
    else if (gone.length) missing.push(...gone.map((c) => `${t.name}.${c}`));
    else if (!t.seeded && (await db.select({ one: sql<number>`1` }).from(t.table).limit(1)).length) notEmpty.push(t.name);
  }
  return { missing, notEmpty };
}

/**
 * Writes the snapshot into `db` in ONE transaction, refusing (and writing nothing) unless the schema is there and every
 * target table is empty (seeded tables aside). Replaces the rows of a seeded table the day carries (a day that doesn't
 * carry it leaves the target's rows), inserts in foreign-key order, fills a table the day is too old to carry where it
 * can be rebuilt from the restored rows (provider_accounts from users), gives every shared verification set a sync row
 * that is behind (so the sync cron rewrites the set from the restored rows), moves each id sequence past the restored
 * ids (users_local_id_seq too) and checks every restored table's row count before committing. Returns the counts.
 */
export async function restoreSnapshot(db: Db, snap: LoadedSnapshot): Promise<BackupCountsByTable> {
  return db.transaction(async (tx) => {
    const target = await checkTarget(tx);
    if (target.missing.length) throw new RestoreRefused('schema', 'The target database is missing tables or columns (apply the migrations first)', target.missing);
    if (target.notEmpty.length) throw new RestoreRefused('not-empty', 'The target database is not empty', target.notEmpty);

    const carried = new Set(snap.carried);
    const written = BACKUP_TABLES.filter((d) => !d.seeded || carried.has(d.name));
    for (const def of written.filter((d) => d.seeded)) await tx.delete(def.table);
    for (const def of written) {
      const rows = snap.tables[def.name];
      for (let i = 0; i < rows.length; i += INSERT_ROWS) await tx.insert(def.table).values(rows.slice(i, i + INSERT_ROWS) as never);
    }
    // Tables the day doesn't carry but can be rebuilt from what it does (each fill counts its own rows).
    const filled = new Map<BackupTableName, number>();
    for (const def of written) {
      if (!def.fillWhenAbsent || carried.has(def.name)) continue;
      await tx.execute(def.fillWhenAbsent);
      const [c] = await tx.select({ n: sql<number>`count(*)::int` }).from(def.table);
      filled.set(def.name, Number(c?.n));
    }
    const labels = [...new Set(snap.tables.shared_txt.map((r) => String(r.label)))].sort();
    if (labels.length) await tx.insert(sharedTxtSync).values(labels.map((label) => ({ label, version: 1, appliedVersion: 0 })));

    for (const def of BACKUP_TABLES.filter((d) => d.serial)) {
      const id = def.columns.id;
      await tx.execute(sql`select setval(pg_get_serial_sequence(${def.name}, 'id'), coalesce(max(${id}), 1), max(${id}) is not null) from ${def.table}`);
    }
    // users.id is not a serial, but users made outside GitHub take theirs from users_local_id_seq (10^15 and up,
    // src/lib/auth/accounts.ts): move it past the restored ones, or the next such sign-in hits a taken id.
    await tx.execute(sql`select setval('users_local_id_seq', max(${users.id}), true) from ${users} where ${users.id} >= ${USER_LOCAL_ID_START} having max(${users.id}) is not null`);
    const expected = (name: BackupTableName) => filled.get(name) ?? snap.tables[name].length;
    for (const def of written) {
      const [c] = await tx.select({ n: sql<number>`count(*)::int` }).from(def.table);
      if (Number(c?.n) !== expected(def.name)) throw new Error(`Restore count check failed for ${def.name}`);
    }
    return Object.fromEntries(BACKUP_TABLES.map((d) => [d.name, expected(d.name)])) as BackupCountsByTable;
  });
}
