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
  getSnapshot: `SELECT day, status, schema_version, started_at, finished_at, counts, sha256, lease_owner, lease_until FROM snapshots WHERE day = ?`,
  listSnapshots: `SELECT day, status, schema_version, started_at, finished_at, counts, sha256 FROM snapshots ORDER BY day`,
  claim: `INSERT INTO snapshots (day, status, schema_version, started_at, lease_owner, lease_until) VALUES (?, 'writing', ?, ?, ?, ?)
    ON CONFLICT (day) DO UPDATE SET schema_version = excluded.schema_version, started_at = excluded.started_at, lease_owner = excluded.lease_owner, lease_until = excluded.lease_until
    WHERE snapshots.status = 'writing' AND (snapshots.lease_until IS NULL OR snapshots.lease_until <= ?)`,
  chunkIndex: `SELECT tbl, seq, sha256 FROM snapshot_chunks WHERE day = ?`,
  putChunk: `INSERT INTO snapshot_chunks (day, tbl, seq, rows, sha256, data) SELECT ?, ?, ?, ?, ?, ? WHERE ${HOLDS_LEASE}
    ON CONFLICT (day, tbl, seq) DO UPDATE SET rows = excluded.rows, sha256 = excluded.sha256, data = excluded.data`,
  dropChunk: `DELETE FROM snapshot_chunks WHERE day = ? AND tbl = ? AND seq = ? AND ${HOLDS_LEASE}`,
  complete: `UPDATE snapshots SET status = 'complete', finished_at = ?, counts = ?, sha256 = ?, lease_owner = NULL, lease_until = NULL
    WHERE day = ? AND status = 'writing' AND lease_owner = ?`,
  release: `UPDATE snapshots SET lease_owner = NULL, lease_until = NULL WHERE day = ? AND lease_owner = ?`,
  deleteDayChunks: `DELETE FROM snapshot_chunks WHERE day = ? AND EXISTS (SELECT 1 FROM snapshots WHERE day = ? AND (lease_until IS NULL OR lease_until <= ?))`,
  deleteDay: `DELETE FROM snapshots WHERE day = ? AND (lease_until IS NULL OR lease_until <= ?)`,
  readChunks: `SELECT seq, rows, sha256, data FROM snapshot_chunks WHERE day = ? AND tbl = ? AND seq >= ? ORDER BY seq LIMIT ?`,
} as const;
