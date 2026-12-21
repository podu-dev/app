/**
 * Migration 0020: pods.point_seq. Additive: existing pods keep every value and start at 0, new pods start at 0, the
 * column is never null, and running it again changes nothing.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { createTestDbAt } from '../helpers/db';

const rows = async <T>(c: PGlite, q: string): Promise<T[]> => (await c.query<T>(q)).rows;

describe('migration 0020 on a database at 0019 with pods', () => {
  let c: PGlite;
  beforeAll(async () => {
    const at = await createTestDbAt(19);
    c = at.client;
    await c.query(`insert into users (id, login, email, gh_created_at) values (583231, 'octocat', 'octo@example.com', '2020-01-01')`);
    await c.query(`insert into pods (id, name, user_id, host, records, status) values (1, 'home', 583231, 'server', '{"@":{"A":["203.0.113.10"]}}', 'active')`);
    await at.migrateRest();
  });

  it('keeps every pod as it was and starts it at 0', async () => {
    expect(await rows(c, `select name, status, records, point_seq from pods`)).toEqual([
      { name: 'home', status: 'active', records: { '@': { A: ['203.0.113.10'] } }, point_seq: 0 },
    ]);
  });

  it('starts new pods at 0 and refuses null', async () => {
    await c.query(`insert into pods (id, name, user_id, host, records, status) values (2, 'other', 583231, 'server', '{"@":{"A":["203.0.113.11"]}}', 'active')`);
    expect(await rows(c, `select point_seq from pods where id = 2`)).toEqual([{ point_seq: 0 }]);
    await expect(c.query(`update pods set point_seq = null where id = 2`)).rejects.toThrow(/null/);
  });

  it('runs again without error and changes nothing', async () => {
    await c.query(`update pods set point_seq = 3 where id = 1`);
    await c.exec(readFileSync('drizzle/0020_point_seq.sql', 'utf8'));
    expect(await rows(c, `select point_seq from pods where id = 1`)).toEqual([{ point_seq: 3 }]);
  });
});
