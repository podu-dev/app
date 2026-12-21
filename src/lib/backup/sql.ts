/**
 * Every statement the backup sends to the libSQL store (SQLite dialect), in one place: the test fake answers exactly
 * these, and a contract test runs them on a real SQLite engine.
 *
 * snapshots: one row per UTC day. `status` is 'writing' until the last chunk is in and then 'complete' (only complete
 * days are ever restored). `lease_owner`/`lease_until` (epoch ms) keep a second run from writing the same day at the
 * same time. `counts` is a JSON object of rows per table; `sha256` covers every chunk (see snapshotDigest).
 * snapshot_chunks: a table's rows in order, as JSON arrays of bounded size, keyed by (day, table, seq).
 */
export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS snapshots (
    day TEXT PRIMARY KEY,
    status TEXT NOT NULL CHECK (status IN ('writing', 'complete')),
    schema_version INTEGER NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    counts TEXT,
    sha256 TEXT,
    lease_owner TEXT,
    lease_until INTEGER
  )`,
  `CREATE TABLE IF NOT EXISTS snapshot_chunks (
    day TEXT NOT NULL,
    tbl TEXT NOT NULL,
    seq INTEGER NOT NULL,
    rows INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    data TEXT NOT NULL,
    PRIMARY KEY (day, tbl, seq)
  )`,
] as const;

const HOLDS_LEASE = `EXISTS (SELECT 1 FROM snapshots WHERE day = ? AND status = 'writing' AND lease_owner = ?)`;

export const SQL = {
  /** args: day */
  getSnapshot: `SELECT day, status, schema_version, started_at, finished_at, counts, sha256, lease_owner, lease_until FROM snapshots WHERE day = ?`,
  /** no args */
  listSnapshots: `SELECT day, status, schema_version, started_at, finished_at, counts, sha256 FROM snapshots ORDER BY day`,
  /**
   * Creates the day as 'writing' with our lease, or takes over a 'writing' day whose lease is free or expired.
   * A complete day or a live lease is left alone. args: day, schema_version, started_at, owner, lease_until, now_ms
   */
  claim: `INSERT INTO snapshots (day, status, schema_version, started_at, lease_owner, lease_until) VALUES (?, 'writing', ?, ?, ?, ?)
    ON CONFLICT (day) DO UPDATE SET schema_version = excluded.schema_version, started_at = excluded.started_at, lease_owner = excluded.lease_owner, lease_until = excluded.lease_until
    WHERE snapshots.status = 'writing' AND (snapshots.lease_until IS NULL OR snapshots.lease_until <= ?)`,
  /** args: day */
  chunkIndex: `SELECT tbl, seq, sha256 FROM snapshot_chunks WHERE day = ?`,
  /** Writes one chunk only while the caller holds the day's lease. args: day, tbl, seq, rows, sha256, data, day, owner */
  putChunk: `INSERT INTO snapshot_chunks (day, tbl, seq, rows, sha256, data) SELECT ?, ?, ?, ?, ?, ? WHERE ${HOLDS_LEASE}
    ON CONFLICT (day, tbl, seq) DO UPDATE SET rows = excluded.rows, sha256 = excluded.sha256, data = excluded.data`,
  /** Removes one chunk only while the caller holds the day's lease. args: day, tbl, seq, day, owner */
  dropChunk: `DELETE FROM snapshot_chunks WHERE day = ? AND tbl = ? AND seq = ? AND ${HOLDS_LEASE}`,
  /** args: finished_at, counts, sha256, day, owner */
  complete: `UPDATE snapshots SET status = 'complete', finished_at = ?, counts = ?, sha256 = ?, lease_owner = NULL, lease_until = NULL
    WHERE day = ? AND status = 'writing' AND lease_owner = ?`,
  /** args: day, owner */
  release: `UPDATE snapshots SET lease_owner = NULL, lease_until = NULL WHERE day = ? AND lease_owner = ?`,
  /** Retention: a day's chunks, unless a live lease holds it. args: day, day, now_ms */
  deleteDayChunks: `DELETE FROM snapshot_chunks WHERE day = ? AND EXISTS (SELECT 1 FROM snapshots WHERE day = ? AND (lease_until IS NULL OR lease_until <= ?))`,
  /** Retention: the day itself, unless a live lease holds it. args: day, now_ms */
  deleteDay: `DELETE FROM snapshots WHERE day = ? AND (lease_until IS NULL OR lease_until <= ?)`,
  /** Restore: up to `limit` chunks of one table from seq on. args: day, tbl, from_seq, limit */
  readChunks: `SELECT seq, rows, sha256, data FROM snapshot_chunks WHERE day = ? AND tbl = ? AND seq >= ? ORDER BY seq LIMIT ?`,
} as const;
