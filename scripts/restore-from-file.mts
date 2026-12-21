/**
 * Checks or restores one backup file downloaded from OneDrive (`Podu backups/podu-db-YYYY-MM-DD.json.gz`).
 *   node scripts/restore-from-file.mts <file.json.gz>
 *   node scripts/restore-from-file.mts <file.json.gz> --restore
 * Without --restore it only checks the file (format, data shape version, checksum, counts) and prints its counts; it
 * reads no environment and touches no database. With --restore it writes the day into DATABASE_URL, which must be an
 * EMPTY database that already has the schema (apply the migrations first), in one transaction. Never prints the URL or
 * any row. Runs on plain Node; ./ts-hooks.mts lets it load the app's TypeScript.
 */
import './ts-hooks.mts';
import { readFileSync, statSync } from 'node:fs';
import { parseArgs } from 'node:util';

const USAGE = `Usage:
  node scripts/restore-from-file.mts <file.json.gz>
      Checks a downloaded OneDrive backup file and prints its day and row counts. Touches no database.
  node scripts/restore-from-file.mts <file.json.gz> --restore
      Restores it into DATABASE_URL. Refuses unless the target has the schema (migrations applied) and every
      restored table is empty (announcements aside: the file's messages replace the migration's seed rows).
Environment: DATABASE_URL (the target, --restore only).`;

/** Far above any real backup file. */
const MAX_FILE_BYTES = 256 * 1024 * 1024;

let values: Record<string, string | boolean | undefined>;
let positionals: string[];
try {
  ({ values, positionals } = parseArgs({
    allowPositionals: true,
    options: { help: { type: 'boolean', short: 'h' }, restore: { type: 'boolean' }, verbose: { type: 'boolean' } },
  }));
} catch {
  console.error(USAGE);
  process.exit(1);
}

if (values.help) {
  console.log(USAGE);
  process.exit(0);
}
if (positionals.length !== 1) {
  console.error(USAGE);
  process.exit(1);
}

const { loadSnapshotFile } = await import('../src/lib/backup/file.ts');
const { checkTarget, restoreSnapshot, RestoreRefused } = await import('../src/lib/backup/restore.ts');

const table = (counts: Record<string, number>) => Object.entries(counts).map(([t, n]) => `${t}=${n}`).join(' ');

async function main(): Promise<number> {
  const path = positionals[0];
  const size = statSync(path).size;
  if (size > MAX_FILE_BYTES) {
    console.error('Refused: the file is far larger than any backup.');
    return 2;
  }
  const snap = loadSnapshotFile(readFileSync(path));
  console.error(`Backup file for ${snap.day} (data shape v${snap.schemaVersion}, checksum ${snap.sha256.slice(0, 12)}…) verified: ${table(snap.counts)}`);
  if (!values.restore) {
    console.error('Dry run: nothing was written. Add --restore to write it into DATABASE_URL.');
    return 0;
  }

  const { getDb } = await import('../src/db/client.ts');
  const db = getDb();
  const target = await checkTarget(db);
  if (target.missing.length) {
    console.error(`Refused: the target database is missing tables or columns (apply the migrations first): ${target.missing.join(', ')}`);
    return 2;
  }
  if (target.notEmpty.length) {
    console.error(`Refused: these target tables are not empty: ${target.notEmpty.join(', ')}`);
    return 2;
  }
  const counts = await restoreSnapshot(db, snap);
  console.error(`Restored ${snap.day}: ${table(counts)}. Sequences moved past the restored ids; shared verification sets marked for the next sync.`);
  return 0;
}

let code: number;
try {
  code = await main();
} catch (e) {
  if (e instanceof RestoreRefused) {
    console.error(`Refused (${e.code}): ${e.message}${e.items.length ? `: ${e.items.join(', ')}` : ''}`);
    code = 2;
  } else {
    // By class only unless asked: a database message can quote a value.
    console.error(`Failed: ${e instanceof Error ? e.name : 'unknown error'}${values.verbose && e instanceof Error ? `: ${e.message}` : ''}`);
    code = 1;
  }
}
process.exit(code);
