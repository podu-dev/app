import { gunzipSync, gzipSync } from 'node:zlib';
import { DAY_RE, RestoreRefused, revive, type BackupCountsByTable, type LoadedSnapshot } from './restore';
import { BACKUP_SHAPE_VERSION, BACKUP_TABLE_NAMES, BACKUP_TABLES, READABLE_SHAPE_VERSIONS, sha256, tablesOfVersion, type BackupTableName, type SnapshotData, type SnapshotRow } from './tables';

/**
 * One backup day as a single file: gzip of the JSON
 * `{ format: 'podu-backup', shapeVersion, day, createdAt, counts, sha256, tables }`, where `tables` holds the same rows
 * the off-site store keeps (timestamps as ISO strings) and `sha256` is over the canonical JSON of `tables` (the tables
 * in backup order). The nightly OneDrive copy is this file; loadSnapshotFile reads it back for a restore.
 */

export const BACKUP_FILE_FORMAT = 'podu-backup';
/** Exactly a backup file's name, nothing before or after it. */
export const BACKUP_FILE_RE = /^podu-db-\d{4}-\d{2}-\d{2}\.json\.gz$/;
/** A gunzipped file larger than this is refused (far above any real backup). */
export const MAX_FILE_JSON_BYTES = 512 * 1024 * 1024;

/** `podu-db-YYYY-MM-DD.json.gz` for a valid day; throws for anything else, so no other text reaches a file name. */
export function backupFileName(day: string): string {
  if (!DAY_RE.test(day)) throw new RestoreRefused('bad-day', 'The day must be YYYY-MM-DD');
  return `podu-db-${day}.json.gz`;
}

/** The canonical JSON of the tables a day carries: backup order, rows as stored. */
const canonicalTables = (tables: Partial<Record<BackupTableName, unknown>>, names: readonly BackupTableName[]): string =>
  JSON.stringify(Object.fromEntries(names.map((n) => [n, tables[n]])));

export type BackupFile = { name: string; body: Buffer; sha256: string; counts: BackupCountsByTable };

/** The file for `day` from a snapshot read (readSnapshot). Every backed-up table is carried. */
export function buildBackupFile(data: SnapshotData, day: string, createdAt: Date): BackupFile {
  const name = backupFileName(day);
  const tablesJson = canonicalTables(data, BACKUP_TABLE_NAMES);
  const digest = sha256(tablesJson);
  const counts = Object.fromEntries(BACKUP_TABLE_NAMES.map((n) => [n, data[n].length])) as BackupCountsByTable;
  const header = JSON.stringify({ format: BACKUP_FILE_FORMAT, shapeVersion: BACKUP_SHAPE_VERSION, day, createdAt: createdAt.toISOString(), counts, sha256: digest });
  const json = `${header.slice(0, -1)},"tables":${tablesJson}}`;
  return { name, body: gzipSync(Buffer.from(json, 'utf8')), sha256: digest, counts };
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const sameKeys = (o: Record<string, unknown>, names: readonly string[]) => Object.keys(o).sort().join() === [...names].sort().join();
const corrupt = (message: string) => new RestoreRefused('corrupt', message);

/**
 * Reads and checks a downloaded backup file: gzip, the format, a data shape this code reads, the day, exactly the
 * tables of that version, one count per table, the checksum over the tables and every table's row count. Anything
 * else → RestoreRefused. Returns the same shape a restore from the store uses (restoreSnapshot), so it restores the
 * same way. Pure: reads nothing but the bytes given.
 */
export function loadSnapshotFile(buf: Uint8Array): LoadedSnapshot {
  let text: string;
  try {
    text = gunzipSync(buf, { maxOutputLength: MAX_FILE_JSON_BYTES }).toString('utf8');
  } catch {
    throw corrupt('The file is not a readable gzip file (or is too large)');
  }
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    throw corrupt('The file does not hold valid JSON');
  }
  if (!isObject(doc) || doc.format !== BACKUP_FILE_FORMAT) throw corrupt('The file is not a Podu backup');
  const version = doc.shapeVersion;
  if (typeof version !== 'number' || !READABLE_SHAPE_VERSIONS.includes(version)) {
    throw new RestoreRefused('version', `The file has data shape version ${String(version)}; this code reads versions ${READABLE_SHAPE_VERSIONS.join(', ')}`);
  }
  if (typeof doc.day !== 'string' || !DAY_RE.test(doc.day)) throw new RestoreRefused('bad-day', 'The file has no valid day');
  const day = doc.day;
  const carried = tablesOfVersion(version);
  const names = carried.map((d) => d.name);
  const { tables, counts } = doc;
  if (!isObject(tables) || !sameKeys(tables, names)) throw corrupt('The file does not hold exactly the tables of its data shape version');
  if (!isObject(counts) || !sameKeys(counts, names)) throw corrupt('The file has no valid counts');
  for (const n of Object.values(counts)) if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) throw corrupt('The file has no valid counts');
  if (typeof doc.sha256 !== 'string' || sha256(canonicalTables(tables, names)) !== doc.sha256) throw corrupt('The file does not match its checksum');

  const out = Object.fromEntries(BACKUP_TABLES.map((d) => [d.name, []])) as unknown as Record<BackupTableName, SnapshotRow[]>;
  for (const def of carried) {
    const rows = tables[def.name];
    if (!Array.isArray(rows) || rows.length !== counts[def.name]) throw corrupt(`The ${def.name} rows do not match the stored count`);
    out[def.name] = rows.map((r) => revive(def, r, version));
  }
  const allCounts = Object.fromEntries(BACKUP_TABLES.map((d) => [d.name, (counts[d.name] as number | undefined) ?? 0])) as BackupCountsByTable;
  return { day, schemaVersion: version, sha256: doc.sha256, counts: allCounts, tables: out, carried: names };
}
