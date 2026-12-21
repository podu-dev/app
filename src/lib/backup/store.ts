import { createClient, type Client, type InStatement, type ResultSet } from '@libsql/client/web';

/**
 * The off-site backup store: a libSQL database reached over HTTPS (Workers/Vercel friendly, no native modules). The
 * rest of the code sees only this small interface, so tests use an in-memory fake. Never logs a URL, token or row.
 */
export type BackupValue = string | number | null;
export type BackupStmt = { sql: string; args: BackupValue[] };
export type BackupRow = Record<string, BackupValue>;
export type BackupResult = { rows: BackupRow[]; rowsAffected: number };

export interface BackupStore {
  execute(stmt: BackupStmt): Promise<BackupResult>;
  /** Runs the statements as one write transaction: all apply or none. */
  batch(stmts: BackupStmt[]): Promise<BackupResult[]>;
  close(): void;
}

/** A failed call to the store. The message is fixed: the client's own message can echo statements or the URL. */
export class BackupStoreError extends Error {
  constructor() {
    super('Backup store call failed');
    this.name = 'BackupStoreError';
  }
}

export type BackupStoreConfig = { url: string; authToken: string };

/**
 * TURSO_DATABASE_URL (libsql:// or https://) and TURSO_AUTH_TOKEN, or null when either is unset or the URL is not one
 * of those schemes or carries a query string (plain http, websockets and `?tls=0` are refused). Reads only the two variables; never logs them.
 */
export function backupConfigFromEnv(env: Record<string, string | undefined> = process.env): BackupStoreConfig | null {
  const url = env.TURSO_DATABASE_URL?.trim();
  const authToken = env.TURSO_AUTH_TOKEN?.trim();
  if (!url || !authToken) return null;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'libsql:' && parsed.protocol !== 'https:') return null;
  // No query string: the client reads `?tls=0` (libsql:// over plain http) and `?authToken=` from it.
  if (parsed.search) return null;
  return { url, authToken };
}

const value = (v: unknown): BackupValue => {
  if (v === null || typeof v === 'string' || typeof v === 'number') return v;
  if (typeof v === 'bigint') return Number(v);
  throw new BackupStoreError(); // blobs are never written, so never read
};

const toResult = (rs: ResultSet): BackupResult => ({
  rows: rs.rows.map((row) => Object.fromEntries(rs.columns.map((c, i) => [c, value(row[i])]))),
  rowsAffected: rs.rowsAffected,
});

const toLibsql = (s: BackupStmt): InStatement => ({ sql: s.sql, args: s.args });

/** Wraps a libSQL client. Every failure becomes a BackupStoreError (no client message, no statement text). */
export function libsqlStore(client: Client): BackupStore {
  return {
    async execute(stmt) {
      try {
        return toResult(await client.execute(toLibsql(stmt)));
      } catch (e) {
        if (e instanceof BackupStoreError) throw e;
        throw new BackupStoreError();
      }
    },
    async batch(stmts) {
      try {
        return (await client.batch(stmts.map(toLibsql), 'write')).map(toResult);
      } catch (e) {
        if (e instanceof BackupStoreError) throw e;
        throw new BackupStoreError();
      }
    },
    close: () => client.close(),
  };
}

/** The configured store over HTTPS, or null when the backup is not configured. */
export function backupStoreFromEnv(env: Record<string, string | undefined> = process.env): BackupStore | null {
  const config = backupConfigFromEnv(env);
  if (!config) return null;
  return libsqlStore(createClient({ url: config.url, authToken: config.authToken, intMode: 'number' }));
}
