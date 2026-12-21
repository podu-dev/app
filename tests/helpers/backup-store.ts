import { SCHEMA, SQL } from '@/lib/backup/sql';
import { BackupStoreError, type BackupResult, type BackupRow, type BackupStmt, type BackupStore, type BackupValue } from '@/lib/backup/store';

type Snap = {
  day: string;
  status: 'writing' | 'complete';
  schema_version: number;
  started_at: string;
  finished_at: string | null;
  counts: string | null;
  sha256: string | null;
  lease_owner: string | null;
  lease_until: number | null;
};
type ChunkRow = { day: string; tbl: string; seq: number; rows: number; sha256: string; data: string };

const k = (day: string, tbl: string, seq: number) => `${day}\u0000${tbl}\u0000${seq}`;
const str = (v: BackupValue) => v as string;
const num = (v: BackupValue) => v as number;

/**
 * In-memory model of the backup store's two tables, answering exactly the statements in src/lib/backup/sql.ts (any
 * other SQL throws). A batch applies all or nothing. Never the network.
 * Hooks: `beforeBatch` (runs before each batch, e.g. to simulate another writer), `failWhen` (makes a statement fail).
 */
export class FakeBackupStore implements BackupStore {
  snapshots = new Map<string, Snap>();
  chunks = new Map<string, ChunkRow>();
  log: { sql: string; args: BackupValue[] }[] = [];
  batches = 0;
  closed = 0;
  beforeBatch?: (n: number, stmts: BackupStmt[]) => void;
  failWhen?: (stmt: BackupStmt) => boolean;

  async execute(stmt: BackupStmt): Promise<BackupResult> {
    return this.run(stmt);
  }

  async batch(stmts: BackupStmt[]): Promise<BackupResult[]> {
    this.beforeBatch?.(++this.batches, stmts);
    const saved = { s: new Map([...this.snapshots].map(([d, r]) => [d, { ...r }])), c: new Map(this.chunks) };
    try {
      return stmts.map((s) => this.run(s));
    } catch (e) {
      this.snapshots = saved.s;
      this.chunks = saved.c;
      throw e;
    }
  }

  close(): void {
    this.closed++;
  }

  dayChunks(day: string): ChunkRow[] {
    return [...this.chunks.values()].filter((c) => c.day === day);
  }

  private holds(day: BackupValue, owner: BackupValue): boolean {
    const s = this.snapshots.get(str(day));
    return !!s && s.status === 'writing' && s.lease_owner === owner;
  }

  private run(stmt: BackupStmt): BackupResult {
    this.log.push({ sql: stmt.sql, args: stmt.args });
    if (this.failWhen?.(stmt)) throw new BackupStoreError();
    const a = stmt.args;
    const none = { rows: [] as BackupRow[], rowsAffected: 0 };
    switch (stmt.sql) {
      case SCHEMA[0]:
      case SCHEMA[1]:
        return none;
      case SQL.getSnapshot: {
        const s = this.snapshots.get(str(a[0]));
        return { rows: s ? [{ ...s }] : [], rowsAffected: 0 };
      }
      case SQL.listSnapshots:
        return {
          rows: [...this.snapshots.values()]
            .sort((x, y) => x.day.localeCompare(y.day))
            .map(({ day, status, schema_version, started_at, finished_at, counts, sha256 }) => ({ day, status, schema_version, started_at, finished_at, counts, sha256 })),
          rowsAffected: 0,
        };
      case SQL.claim: {
        const [day, version, started, owner, until, now] = a;
        const s = this.snapshots.get(str(day));
        if (!s) {
          this.snapshots.set(str(day), { day: str(day), status: 'writing', schema_version: num(version), started_at: str(started), finished_at: null, counts: null, sha256: null, lease_owner: str(owner), lease_until: num(until) });
          return { rows: [], rowsAffected: 1 };
        }
        if (s.status !== 'writing' || (s.lease_until !== null && s.lease_until > num(now))) return none;
        Object.assign(s, { schema_version: num(version), started_at: str(started), lease_owner: str(owner), lease_until: num(until) });
        return { rows: [], rowsAffected: 1 };
      }
      case SQL.chunkIndex:
        return { rows: this.dayChunks(str(a[0])).map(({ tbl, seq, sha256 }) => ({ tbl, seq, sha256 })), rowsAffected: 0 };
      case SQL.putChunk: {
        const [day, tbl, seq, rows, sha256, data, d2, owner] = a;
        if (!this.holds(d2, owner)) return none;
        this.chunks.set(k(str(day), str(tbl), num(seq)), { day: str(day), tbl: str(tbl), seq: num(seq), rows: num(rows), sha256: str(sha256), data: str(data) });
        return { rows: [], rowsAffected: 1 };
      }
      case SQL.dropChunk: {
        const [day, tbl, seq, d2, owner] = a;
        if (!this.holds(d2, owner)) return none;
        return { rows: [], rowsAffected: this.chunks.delete(k(str(day), str(tbl), num(seq))) ? 1 : 0 };
      }
      case SQL.complete: {
        const [finished, counts, sha256, day, owner] = a;
        if (!this.holds(day, owner)) return none;
        Object.assign(this.snapshots.get(str(day))!, { status: 'complete', finished_at: str(finished), counts: str(counts), sha256: str(sha256), lease_owner: null, lease_until: null });
        return { rows: [], rowsAffected: 1 };
      }
      case SQL.release: {
        const s = this.snapshots.get(str(a[0]));
        if (!s || s.lease_owner !== a[1]) return none;
        Object.assign(s, { lease_owner: null, lease_until: null });
        return { rows: [], rowsAffected: 1 };
      }
      case SQL.deleteDayChunks: {
        const [day, d2, now] = a;
        const s = this.snapshots.get(str(d2));
        if (!s || (s.lease_until !== null && s.lease_until > num(now))) return none;
        let n = 0;
        for (const c of this.dayChunks(str(day))) if (this.chunks.delete(k(c.day, c.tbl, c.seq))) n++;
        return { rows: [], rowsAffected: n };
      }
      case SQL.deleteDay: {
        const s = this.snapshots.get(str(a[0]));
        if (!s || (s.lease_until !== null && s.lease_until > num(a[1]))) return none;
        this.snapshots.delete(str(a[0]));
        return { rows: [], rowsAffected: 1 };
      }
      case SQL.readChunks: {
        const [day, tbl, from, limit] = a;
        const rows = this.dayChunks(str(day))
          .filter((c) => c.tbl === tbl && c.seq >= num(from))
          .sort((x, y) => x.seq - y.seq)
          .slice(0, num(limit))
          .map(({ seq, rows, sha256, data }) => ({ seq, rows, sha256, data }));
        return { rows, rowsAffected: 0 };
      }
      default:
        throw new Error(`FakeBackupStore: unexpected SQL ${stmt.sql.slice(0, 60)}`);
    }
  }
}
