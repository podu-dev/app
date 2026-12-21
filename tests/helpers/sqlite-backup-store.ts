import { DatabaseSync } from 'node:sqlite';
import type { BackupResult, BackupRow, BackupStmt, BackupStore } from '@/lib/backup/store';

/**
 * The backup store over Node's built-in in-memory SQLite (libSQL speaks the same dialect), so a contract test can run
 * the real statements of src/lib/backup/sql.ts. No file, no network, no extra dependency.
 */
export class SqliteBackupStore implements BackupStore {
  readonly db = new DatabaseSync(':memory:');

  async execute(stmt: BackupStmt): Promise<BackupResult> {
    return this.run(stmt);
  }

  async batch(stmts: BackupStmt[]): Promise<BackupResult[]> {
    this.db.exec('BEGIN');
    try {
      const out = stmts.map((s) => this.run(s));
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  close(): void {}

  private run(stmt: BackupStmt): BackupResult {
    const p = this.db.prepare(stmt.sql);
    if (p.columns().length) return { rows: p.all(...stmt.args) as BackupRow[], rowsAffected: 0 };
    return { rows: [], rowsAffected: Number(p.run(...stmt.args).changes) };
  }
}
