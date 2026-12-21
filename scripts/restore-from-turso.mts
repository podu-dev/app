/**
 * Lists, prints or restores the nightly off-site backups (the libSQL backup store).
 *   node scripts/restore-from-turso.mts --list
 *   node scripts/restore-from-turso.mts --day YYYY-MM-DD --print [--json] [--out FILE]
 *   node scripts/restore-from-turso.mts --day YYYY-MM-DD --restore [--yes]
 * Reads TURSO_DATABASE_URL and TURSO_AUTH_TOKEN (the store) and, for --restore, DATABASE_URL (the target). A restore
 * goes only into an EMPTY database that already has the schema (apply the migrations first), in one transaction;
 * without --yes it only checks the target and says what it would write. Never prints the URLs or the token.
 * Runs on plain Node; ./ts-hooks.mts lets it load the app's TypeScript.
 */
import './ts-hooks.mts';
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

const USAGE = `Usage:
  node scripts/restore-from-turso.mts --list
      Every backup day with its status and row counts.
  node scripts/restore-from-turso.mts --day YYYY-MM-DD --print [--json] [--out FILE]
      Checks one complete day and prints its counts; --json writes the whole snapshot as JSON to stdout,
      or to FILE with --out (a new file, readable by you only). The JSON holds personal data: handle it with care.
  node scripts/restore-from-turso.mts --day YYYY-MM-DD --restore [--yes]
      Restores one complete day into DATABASE_URL. Refuses unless the target has the schema (migrations applied)
      and every restored table is empty (announcements aside: the day's messages replace the migration's seed rows).
      Without --yes it only checks and prints the plan.
Environment: TURSO_DATABASE_URL, TURSO_AUTH_TOKEN (the backup store); DATABASE_URL (the target, --restore only).`;

let values: Record<string, string | boolean | undefined>;
try {
  ({ values } = parseArgs({
    options: {
      help: { type: 'boolean', short: 'h' },
      list: { type: 'boolean' },
      day: { type: 'string' },
      print: { type: 'boolean' },
      json: { type: 'boolean' },
      out: { type: 'string' },
      restore: { type: 'boolean' },
      yes: { type: 'boolean' },
      verbose: { type: 'boolean' },
    },
  }));
} catch {
  console.error(USAGE);
  process.exit(1);
}

if (values.help) {
  console.log(USAGE);
  process.exit(0);
}
const modes = [values.list, values.print, values.restore].filter(Boolean).length;
if (modes !== 1 || ((values.print || values.restore) && typeof values.day !== 'string') || (values.list && values.day)) {
  console.error(USAGE);
  process.exit(1);
}

const { backupStoreFromEnv, BackupStoreError } = await import('../src/lib/backup/store.ts');
const { checkTarget, listSnapshots, loadSnapshot, restoreSnapshot, RestoreRefused } = await import('../src/lib/backup/restore.ts');

const store = backupStoreFromEnv(process.env);
if (!store) {
  console.error('The backup store is not configured: set TURSO_DATABASE_URL (libsql:// or https://) and TURSO_AUTH_TOKEN.');
  process.exit(1);
}

const table = (counts: Record<string, number> | null) => (counts ? Object.entries(counts).map(([t, n]) => `${t}=${n}`).join(' ') : '-');

async function main(): Promise<number> {
  if (values.list) {
    const days = await listSnapshots(store!);
    if (days.length === 0) console.log('No backups.');
    for (const d of days) console.log(`${d.day}  ${d.status.padEnd(8)}  v${d.schemaVersion}  ${table(d.counts)}`);
    return 0;
  }

  const day = String(values.day);
  const snap = await loadSnapshot(store!, day);
  console.error(`Backup ${snap.day} (data shape v${snap.schemaVersion}, checksum ${snap.sha256.slice(0, 12)}…) verified: ${table(snap.counts)}`);

  if (values.print) {
    if (values.json) {
      const text = JSON.stringify({ day: snap.day, schemaVersion: snap.schemaVersion, sha256: snap.sha256, counts: snap.counts, tables: snap.tables }, null, 2) + '\n';
      if (typeof values.out === 'string') {
        writeFileSync(values.out, text, { flag: 'wx', mode: 0o600 });
        console.error(`Wrote ${values.out}`);
      } else process.stdout.write(text);
    }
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
  if (!values.yes) {
    console.error(`Dry run: the target is empty and has the schema. Would restore ${table(snap.counts)}. Add --yes to write.`);
    return 0;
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
  } else if (e instanceof BackupStoreError) {
    console.error('The backup store call failed (check the URL, the token and the network).');
    code = 1;
  } else {
    // By class only unless asked: a database message can quote a value.
    console.error(`Failed: ${e instanceof Error ? e.name : 'unknown error'}${values.verbose && e instanceof Error ? `: ${e.message}` : ''}`);
    code = 1;
  }
}
store.close();
process.exit(code);
