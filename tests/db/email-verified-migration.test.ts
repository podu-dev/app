/**
 * Migration 0014: users.email_verified. Additive: existing users, their emails and pods stay; every existing email is
 * unverified (the GitHub-only sign-in never checked it), and running the migration again changes nothing.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { createTestDbAt } from '../helpers/db';

const rows = async <T>(c: PGlite, q: string): Promise<T[]> => (await c.query<T>(q)).rows;

describe('migration 0014 on a database at 0013 with users', () => {
  let c: PGlite;
  beforeAll(async () => {
    const at = await createTestDbAt(13);
    c = at.client;
    await c.query(`insert into users (id, login, email, gh_created_at) values (583231, 'octocat', 'Octo@Example.com', '2020-01-01'), (9919, 'old-timer', null, '2019-01-01')`);
    await c.query(`insert into pods (name, user_id, host, records, status) values ('cat', 583231, 'vercel', '{}', 'active')`);
    await at.migrateRest();
  });

  it('keeps every user, email and pod; every existing email is unverified', async () => {
    expect(await rows(c, 'select id::text, login, email, email_verified from users order by users.id')).toEqual([
      { id: '9919', login: 'old-timer', email: null, email_verified: false },
      { id: '583231', login: 'octocat', email: 'Octo@Example.com', email_verified: false },
    ]);
    expect(await rows(c, 'select name, user_id::text from pods')).toEqual([{ name: 'cat', user_id: '583231' }]);
  });

  it('the column is boolean, not null, default false', async () => {
    expect(await rows(c, `select data_type, is_nullable, column_default from information_schema.columns where table_name = 'users' and column_name = 'email_verified'`)).toEqual([
      { data_type: 'boolean', is_nullable: 'NO', column_default: 'false' },
    ]);
    await c.query(`insert into users (id, login, email, gh_created_at) values (1, 'new', 'new@example.com', now())`);
    expect(await rows(c, 'select email_verified from users where id = 1')).toEqual([{ email_verified: false }]);
  });

  it('runs again without error and changes nothing', async () => {
    await c.query(`update users set email_verified = true where id = 583231`);
    await c.exec(readFileSync('drizzle/0014_email_verified.sql', 'utf8'));
    expect(await rows(c, 'select id::text, email_verified from users order by users.id')).toEqual([
      { id: '1', email_verified: false },
      { id: '9919', email_verified: false },
      { id: '583231', email_verified: true },
    ]);
  });
});
