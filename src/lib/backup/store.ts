import { createClient, type Client, type InStatement, type ResultSet } from '@libsql/client/web';

export type BackupValue = string | number | null;
export type BackupStmt = { sql: string; args: BackupValue[] };
export type BackupRow = Record<string, BackupValue>;
export type BackupResult = { rows: BackupRow[]; rowsAffected: number };

export interface BackupStore {
  execute(stmt: BackupStmt): Promise<BackupResult>;
  batch(stmts: BackupStmt[]): Promise<BackupResult[]>;
  close(): void;
}

export class BackupStoreError extends Error {
  constructor() {
    super('Backup store call failed');
    this.name = 'BackupStoreError';
  }
}

export type BackupStoreConfig = { url: string; authToken: string };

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
  if (parsed.search) return null;
  return { url, authToken };
}

const value = (v: unknown): BackupValue => {
  if (v === null || typeof v === 'string' || typeof v === 'number') return v;
  if (typeof v === 'bigint') return Number(v);
  throw new BackupStoreError();
};

const toResult = (rs: ResultSet): BackupResult => ({
  rows: rs.rows.map((row) => Object.fromEntries(rs.columns.map((c, i) => [c, value(row[i])]))),
  rowsAffected: rs.rowsAffected,
});

const toLibsql = (s: BackupStmt): InStatement => ({ sql: s.sql, args: s.args });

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

export function backupStoreFromEnv(env: Record<string, string | undefined> = process.env): BackupStore | null {
  const config = backupConfigFromEnv(env);
  if (!config) return null;
  return libsqlStore(createClient({ url: config.url, authToken: config.authToken, intMode: 'number' }));
}
