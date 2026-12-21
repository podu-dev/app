/**
 * Migration 0018: the pod_ddns_tokens table. Additive: existing pods are untouched, a token row goes with its pod, only
 * 64-character lower-case hex digests are stored, one token per pod and per digest, and running it again changes nothing.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { createTestDbAt } from '../helpers/db';

const rows = async <T>(c: PGlite, q: string): Promise<T[]> => (await c.query<T>(q)).rows;
const HASH_A = 'a'.repeat(64);
const HASH_B = 'b'.repeat(64);

describe('migration 0018 on a database at 0017 with pods', () => {
  let c: PGlite;
  beforeAll(async () => {
    const at = await createTestDbAt(17);
    c = at.client;
    await c.query(`insert into users (id, login, email, gh_created_at) values (583231, 'octocat', 'octo@example.com', '2020-01-01')`);
    await c.query(`insert into pods (id, name, user_id, host, records, status) values (1, 'home', 583231, 'server', '{"@":{"A":["203.0.113.10"]}}', 'active')`);
    await c.query(`insert into pods (id, name, user_id, host, records, status) values (2, 'other', 583231, 'server', '{"@":{"A":["203.0.113.11"]}}', 'active')`);
    await at.migrateRest();
  });

  it('keeps every pod as it was', async () => {
    expect(await rows(c, `select name, status, records from pods order by id`)).toEqual([
      { name: 'home', status: 'active', records: { '@': { A: ['203.0.113.10'] } } },
      { name: 'other', status: 'active', records: { '@': { A: ['203.0.113.11'] } } },
    ]);
  });

  it('stores one digest per pod, digests only, each digest once', async () => {
    await c.query(`insert into pod_ddns_tokens (pod_id, token_hash) values (1, '${HASH_A}')`);
    expect(await rows(c, `select pod_id::int, token_hash, last_used_at, last_ip_change_at, created_at is not null as dated from pod_ddns_tokens`)).toEqual([
      { pod_id: 1, token_hash: HASH_A, last_used_at: null, last_ip_change_at: null, dated: true },
    ]);
    await expect(c.query(`insert into pod_ddns_tokens (pod_id, token_hash) values (1, '${HASH_B}')`)).rejects.toThrow(/duplicate key/);
    await expect(c.query(`insert into pod_ddns_tokens (pod_id, token_hash) values (2, '${HASH_A}')`)).rejects.toThrow(/duplicate key/);
    await expect(c.query(`insert into pod_ddns_tokens (pod_id, token_hash) values (2, 'podu_ddns_plaintext')`)).rejects.toThrow(/pod_ddns_tokens_hash_check/);
    await expect(c.query(`insert into pod_ddns_tokens (pod_id, token_hash) values (2, '${HASH_A.toUpperCase().slice(0, 64)}')`)).rejects.toThrow(/pod_ddns_tokens_hash_check/);
    await expect(c.query(`insert into pod_ddns_tokens (pod_id, token_hash) values (99, '${HASH_B}')`)).rejects.toThrow(/foreign key/);
  });

  it('runs again without error and changes nothing', async () => {
    await c.exec(readFileSync('drizzle/0018_ddns_tokens.sql', 'utf8'));
    expect(await rows(c, `select count(*)::int as n from pod_ddns_tokens`)).toEqual([{ n: 1 }]);
  });

  it('a token goes with its pod', async () => {
    await c.query(`delete from pods where id = 1`);
    expect(await rows(c, `select count(*)::int as n from pod_ddns_tokens`)).toEqual([{ n: 0 }]);
  });
});
