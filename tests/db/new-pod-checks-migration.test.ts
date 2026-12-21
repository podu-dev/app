/**
 * Migration 0017: pods.retargeted_at, pods.ai_check and the ai_usage table. Additive: existing pods keep every value and
 * read null in the new columns, and running the migration again changes nothing.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { createTestDbAt } from '../helpers/db';

const rows = async <T>(c: PGlite, q: string): Promise<T[]> => (await c.query<T>(q)).rows;

describe('migration 0017 on a database at 0016 with pods', () => {
  let c: PGlite;
  beforeAll(async () => {
    const at = await createTestDbAt(16);
    c = at.client;
    await c.query(`insert into users (id, login, email, gh_created_at) values (583231, 'octocat', 'octo@example.com', '2020-01-01')`);
    await c.query(`insert into pods (name, user_id, host, records, status, pointed_at) values ('cat', 583231, 'vercel', '{}', 'active', '2027-01-01T00:00:00Z')`);
    await at.migrateRest();
  });

  it('keeps every pod; the new columns read null', async () => {
    expect(await rows(c, `select name, status, retargeted_at, ai_check, pointed_at is not null as pointed from pods`)).toEqual([
      { name: 'cat', status: 'active', retargeted_at: null, ai_check: null, pointed: true },
    ]);
  });

  it('ai_usage: one row per YYYY-MM month, counters default to 0', async () => {
    await c.query(`insert into ai_usage (month) values ('2027-03')`);
    expect(await rows(c, `select month, calls, input_tokens::text, output_tokens::text, cost_micro_usd::text from ai_usage`)).toEqual([
      { month: '2027-03', calls: 0, input_tokens: '0', output_tokens: '0', cost_micro_usd: '0' },
    ]);
    await expect(c.query(`insert into ai_usage (month) values ('2027-3')`)).rejects.toThrow(/ai_usage_month_check/);
    await expect(c.query(`insert into ai_usage (month) values ('2027-03')`)).rejects.toThrow(/duplicate key/);
  });

  it('runs again without error and changes nothing', async () => {
    await c.query(`update pods set retargeted_at = '2027-02-01T00:00:00Z'`);
    await c.exec(readFileSync('drizzle/0017_new_pod_checks.sql', 'utf8'));
    expect(await rows(c, `select retargeted_at is not null as kept from pods`)).toEqual([{ kept: true }]);
    expect(await rows(c, `select count(*)::int as n from ai_usage`)).toEqual([{ n: 1 }]);
  });
});
