/**
 * Migration 0013: provider_accounts (with the GitHub backfill), the local user id sequence, and the admins tables with
 * their guard trigger. The admins part must match the SQL that was applied by hand (tests/db/fixtures) and must run
 * cleanly on a database that already has it.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { createTestDbAt } from '../helpers/db';

const OWNER = 108043975;
const BY_HAND = readFileSync('tests/db/fixtures/admins-by-hand.sql', 'utf8');
const T0 = '2020-01-02T03:04:05.000Z';

const rows = async <T>(c: PGlite, q: string): Promise<T[]> => (await c.query<T>(q)).rows;
const fails = async (c: PGlite, q: string) => {
  let error: unknown = null;
  try {
    await c.exec(q);
  } catch (e) {
    error = e;
  }
  // A failed statement inside an explicit transaction leaves it aborted; end it so the next test starts clean.
  await c.exec('ROLLBACK').catch(() => {});
  return error instanceof Error ? error.message : null;
};
const addUser = (c: PGlite, id: number, login: string, lastLogin: string | null = null) =>
  c.query(`insert into users (id, login, gh_created_at, last_login_at) values ($1, $2, $3, $4)`, [id, login, T0, lastLogin]);
const adminRows = (c: PGlite) => rows<{ provider: string; provider_account_id: string; user_id: string; note: string }>(c, 'select provider, provider_account_id, user_id::text, note from admins order by 1, 2');

/** Columns, constraints, indexes, triggers, the guard function and its grants of the admin tables. */
async function adminCatalog(c: PGlite) {
  const tables = `('admins'::regclass, 'admin_sessions'::regclass)`;
  return {
    columns: await rows(
      c,
      `select c.relname, a.attname, format_type(a.atttypid, a.atttypmod) as type, a.attnotnull, pg_get_expr(d.adbin, d.adrelid) as def
       from pg_attribute a join pg_class c on c.oid = a.attrelid left join pg_attrdef d on d.adrelid = a.attrelid and d.adnum = a.attnum
       where a.attrelid in ${tables} and a.attnum > 0 and not a.attisdropped order by 1, a.attnum`,
    ),
    constraints: await rows(c, `select conrelid::regclass::text as t, conname, pg_get_constraintdef(oid) as def from pg_constraint where conrelid in ${tables} order by 1, 2`),
    indexes: await rows(c, `select indexname, indexdef from pg_indexes where tablename in ('admins', 'admin_sessions') order by 1`),
    triggers: await rows(c, `select tgname, pg_get_triggerdef(oid) as def from pg_trigger where tgrelid in ${tables} and not tgisinternal order by 1`),
    fn: await rows(c, `select pg_get_functiondef('admins_guard'::regproc) as def, proacl::text as acl from pg_proc where proname = 'admins_guard'`),
  };
}

describe('migration 0013 on a database at 0012 with users and pods', () => {
  let c: PGlite;
  beforeAll(async () => {
    const at = await createTestDbAt(12);
    c = at.client;
    await addUser(c, 583231, 'octocat', '2026-11-01T00:00:00.000Z');
    await addUser(c, 9_919, 'old-timer');
    await c.query(`insert into pods (name, user_id, host, records, status) values ('cat', 583231, 'vercel', '{}', 'active')`);
    await at.migrateRest();
  });

  it('backfills one github provider account per existing user; user ids and pods are unchanged', async () => {
    expect(await rows(c, 'select id::text from users order by users.id')).toEqual([{ id: '9919' }, { id: '583231' }]);
    expect(await rows(c, `select user_id::text, provider, provider_account_id, login, account_created_at, last_login_at from provider_accounts order by provider_accounts.user_id`)).toEqual([
      { user_id: '9919', provider: 'github', provider_account_id: '9919', login: 'old-timer', account_created_at: new Date(T0), last_login_at: null },
      { user_id: '583231', provider: 'github', provider_account_id: '583231', login: 'octocat', account_created_at: new Date(T0), last_login_at: new Date('2026-11-01T00:00:00.000Z') },
    ]);
    expect(await rows(c, 'select name, user_id::text from pods')).toEqual([{ name: 'cat', user_id: '583231' }]);
  });

  it('new local user ids start at 10^15 and users.id still has no default', async () => {
    const [n] = await rows<{ n: string }>(c, `select nextval('users_local_id_seq')::text as n`);
    expect(BigInt(n.n)).toBeGreaterThanOrEqual(BigInt(10) ** BigInt(15));
    expect(BigInt(n.n)).toBeLessThanOrEqual(BigInt(Number.MAX_SAFE_INTEGER));
    expect(await rows(c, `select column_default from information_schema.columns where table_name = 'users' and column_name = 'id'`)).toEqual([{ column_default: null }]);
    expect(await fails(c, `select setval('users_local_id_seq', 5)`)).toMatch(/out of bounds/);
  });

  it('provider accounts: unique per provider and account id, digits only, known providers, gone with their user', async () => {
    expect(await fails(c, `insert into provider_accounts (user_id, provider, provider_account_id, login, account_created_at) values (9919, 'github', '583231', 'x', now())`)).toMatch(/unique|duplicate/);
    expect(await fails(c, `insert into provider_accounts (user_id, provider, provider_account_id, login, account_created_at) values (9919, 'bitbucket', '1', 'x', now())`)).toMatch(/check/);
    expect(await fails(c, `insert into provider_accounts (user_id, provider, provider_account_id, login, account_created_at) values (9919, 'gitlab', '12a', 'x', now())`)).toMatch(/check/);
    expect(await fails(c, `insert into provider_accounts (user_id, provider, provider_account_id, login, account_created_at) values (9919, 'gitlab', '${'1'.repeat(33)}', 'x', now())`)).toMatch(/check/);
    // The same number at another provider is another account.
    await c.exec(`insert into provider_accounts (user_id, provider, provider_account_id, login, account_created_at) values (9919, 'gitlab', '583231', 'x', now())`);
    await c.exec(`delete from users where id = 9919`);
    expect(await rows(c, `select count(*)::int as n from provider_accounts where user_id = 9919`)).toEqual([{ n: 0 }]);
  });

  it('no owner user here, so no admins row is seeded', async () => {
    expect(await adminRows(c)).toEqual([]);
  });
});

describe('migration 0013 seeds the owner only where the owner user exists', () => {
  it('a fresh database (no users at all): migrates, admins empty', async () => {
    const at = await createTestDbAt(-1);
    await at.migrateRest();
    expect(await adminRows(at.client)).toEqual([]);
    expect(await rows(at.client, 'select count(*)::int as n from provider_accounts')).toEqual([{ n: 0 }]);
  });

  it('a database with the owner user: seeded with the owner row, and the permission is off again afterwards', async () => {
    const at = await createTestDbAt(12);
    await addUser(at.client, OWNER, 'owner-login');
    await at.migrateRest();
    expect(await adminRows(at.client)).toEqual([{ provider: 'github', provider_account_id: String(OWNER), user_id: String(OWNER), note: 'Owner, seeded 2026-11-25' }]);
    expect(await fails(at.client, `delete from admins`)).toMatch(/only be changed by the owner/);
  });
});

describe('migration 0013 on a database that already has the admins tables (applied by hand)', () => {
  let byHand: PGlite;
  let migrated: PGlite;
  beforeAll(async () => {
    const hand = await createTestDbAt(12);
    byHand = hand.client;
    await addUser(byHand, OWNER, 'owner-login');
    await byHand.exec(BY_HAND);
    await byHand.exec(`BEGIN; SET LOCAL podu.allow_admin_change = 'on'; UPDATE admins SET note = 'kept as it was'; COMMIT;`);
    await hand.migrateRest();

    const fresh = await createTestDbAt(12);
    migrated = fresh.client;
    await addUser(migrated, OWNER, 'owner-login');
    await fresh.migrateRest();
  });

  it('runs without error and leaves exactly the one owner row, untouched', async () => {
    expect(await adminRows(byHand)).toEqual([{ provider: 'github', provider_account_id: String(OWNER), user_id: String(OWNER), note: 'kept as it was' }]);
  });

  it('the migration builds the same admin tables, indexes, triggers and function as the SQL applied by hand', async () => {
    const a = await adminCatalog(byHand);
    const b = await adminCatalog(migrated);
    expect(b).toEqual(a);
    expect(a.triggers.map((t) => (t as { tgname: string }).tgname)).toEqual(['admins_guard_rows', 'admins_guard_truncate']);
    expect(a.constraints.length).toBeGreaterThan(5);
  });
});

describe('the admins guard trigger', () => {
  let c: PGlite;
  const SESSION = 'a'.repeat(64);
  beforeAll(async () => {
    const at = await createTestDbAt(12);
    c = at.client;
    await addUser(c, OWNER, 'owner-login');
    await addUser(c, 4242, 'helper');
    await at.migrateRest();
  });

  it('refuses INSERT, UPDATE, DELETE and TRUNCATE without the setting', async () => {
    for (const q of [
      `insert into admins (provider, provider_account_id, user_id, note) values ('github', '4242', 4242, 'helper')`,
      `update admins set note = 'changed'`,
      `delete from admins`,
      `truncate admins cascade`,
      // A wrong value is not enough.
      `BEGIN; SET LOCAL podu.allow_admin_change = 'yes'; delete from admins; COMMIT;`,
    ])
      expect(await fails(c, q), q).toMatch(/only be changed by the owner/);
    // Set on its own, outside a transaction block, it has no effect on the next statement.
    await c.exec(`SET LOCAL podu.allow_admin_change = 'on'`);
    expect(await fails(c, `delete from admins`)).toMatch(/only be changed by the owner/);
    expect(await adminRows(c)).toHaveLength(1);
  });

  it('allows a change inside a transaction that set it, and the setting does not leak into the next transaction', async () => {
    await c.exec(`BEGIN; SET LOCAL podu.allow_admin_change = 'on'; INSERT INTO admins (provider, provider_account_id, user_id, note) VALUES ('github', '4242', 4242, 'helper'); COMMIT;`);
    expect(await adminRows(c)).toHaveLength(2);
    expect(await rows(c, `select coalesce(current_setting('podu.allow_admin_change', true), '') as v`)).not.toEqual([{ v: 'on' }]);
    expect(await fails(c, `delete from admins where provider_account_id = '4242'`)).toMatch(/only be changed by the owner/);
    expect(await fails(c, `BEGIN; update admins set note = 'again' where provider_account_id = '4242'; COMMIT;`)).toMatch(/only be changed by the owner/);
    await c.exec(`BEGIN; SET LOCAL podu.allow_admin_change = 'on'; UPDATE admins SET note = 'helper, renamed' WHERE provider_account_id = '4242'; COMMIT;`);
    expect((await adminRows(c)).find((r) => r.provider_account_id === '4242')?.note).toBe('helper, renamed');
  });

  it('an admins row keeps its user from being deleted (restrict)', async () => {
    expect(await fails(c, `delete from users where id = 4242`)).toMatch(/foreign key/);
  });

  it('deleting the admins row (with the setting) ends its sessions (cascade)', async () => {
    await c.exec(`insert into admin_sessions (token_hash, provider, provider_account_id, expires_at) values ('${SESSION}', 'github', '4242', now() + interval '12 hours')`);
    await c.exec(`insert into admin_sessions (token_hash, provider, provider_account_id, expires_at) values ('${'b'.repeat(64)}', 'github', '${OWNER}', now() + interval '12 hours')`);
    await c.exec(`BEGIN; SET LOCAL podu.allow_admin_change = 'on'; DELETE FROM admins WHERE provider_account_id = '4242'; COMMIT;`);
    expect(await rows(c, `select provider_account_id from admin_sessions`)).toEqual([{ provider_account_id: String(OWNER) }]);
  });

  it('admin sessions need an admins row and a sha-256 hex token hash', async () => {
    expect(await fails(c, `insert into admin_sessions (token_hash, provider, provider_account_id, expires_at) values ('${'c'.repeat(64)}', 'gitlab', '${OWNER}', now())`)).toMatch(/foreign key/);
    expect(await fails(c, `insert into admin_sessions (token_hash, provider, provider_account_id, expires_at) values ('not-a-hash', 'github', '${OWNER}', now())`)).toMatch(/check/);
  });

  it('the guard function is not executable by PUBLIC', async () => {
    const [f] = await rows<{ acl: string | null }>(c, `select proacl::text as acl from pg_proc where proname = 'admins_guard'`);
    expect(f.acl).not.toBeNull();
    expect(f.acl).not.toMatch(/(^|[{,])=X/);
  });
});
