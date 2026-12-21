import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;
let db: Db | undefined;
export function getDb(): Db {
  if (!db) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error('DATABASE_URL is not set');
    // max_pipeline 1: never send a query before the previous one answered. The Supabase transaction pooler hangs for
    // good when postgres.js pipelines several queries on one connection (pages that read in parallel never finished;
    // reproduced 2026-11-24: 6 parallel selects hang, the same with max_pipeline 1 answer in ~1.3 s).
    db = drizzle(postgres(url, { prepare: false, max: 1, max_pipeline: 1 }), { schema }) as unknown as Db;
  }
  return db;
}
