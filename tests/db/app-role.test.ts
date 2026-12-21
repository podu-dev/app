/**
 * scripts/sql/app-role.sql: the podu_app role reads and writes the app's tables but can only read admins. PGlite runs
 * as a superuser and enforces table and sequence privileges after SET ROLE, which is what these tests check. It can't
 * test a real login with the password or the Supabase pooler.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { createTestDbAt } from '../helpers/db';

const SCRIPT = readFileSync('scripts/sql/app-role.sql', 'utf8');
const UNDO = readFileSync('scripts/sql/app-role-undo.sql', 'utf8');
const withPassword = SCRIPT.replace("'CHANGE-ME-choose-a-password'", "'test-only-password-0123456789'");
const OWNER = 108043975;
const HASH = (ch: string) => ch.repeat(64);

/** Runs SQL as podu_app; returns the error message or null. The role is always reset afterwards. */
async function asApp(c: PGlite, q: string): Promise<string | null> {
  try {
    await c.exec(`SET ROLE podu_app; ${q}`);
    return null;
  } catch (e) {
    await c.exec('ROLLBACK').catch(() => {});
    return e instanceof Error ? e.message : String(e);
  } finally {
    await c.exec('RESET ROLE');
  }
}
const one = async <T>(c: PGlite, q: string) => (await c.query<T>(q)).rows[0];
/** The rows podu_app can see in a table. */
async function countAs(c: PGlite, table: string): Promise<number> {
  await c.exec('SET ROLE podu_app');
  try {
    return (await c.query<{ n: number }>(`select count(*)::int as n from ${table}`)).rows[0].n;
  } finally {
    await c.exec('RESET ROLE');
  }
}

let c: PGlite;
beforeAll(async () => {
  const at = await createTestDbAt(-1);
  await at.migrateRest();
  c = at.client;
  await c.query(`insert into users (id, login, gh_created_at) values ($1, 'owner', now()), (77, 'someone', now())`, [OWNER]);
  await c.exec(`BEGIN; SET LOCAL podu.allow_admin_change = 'on'; INSERT INTO admins (provider, provider_account_id, user_id, note) VALUES ('github', '${OWNER}', ${OWNER}, 'owner'); COMMIT;`);
});

describe('app-role.sql', () => {
  it('refuses to run while the password placeholder is still there, and creates nothing', async () => {
    await expect(c.exec(SCRIPT)).rejects.toThrow(/Replace CHANGE-ME-choose-a-password/);
    expect(await one(c, `select count(*)::int as n from pg_roles where rolname = 'podu_app'`)).toEqual({ n: 0 });
    await expect(c.exec(SCRIPT.replace("'CHANGE-ME-choose-a-password'", "'short'"))).rejects.toThrow(/at least 16/);
  });

  it('creates a plain login role, and running it again is fine', async () => {
    await c.exec(withPassword);
    await c.exec(withPassword);
    expect(await one(c, `select rolcanlogin, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, rolreplication from pg_roles where rolname = 'podu_app'`)).toEqual({
      rolcanlogin: true,
      rolsuper: false,
      rolcreaterole: false,
      rolcreatedb: false,
      rolbypassrls: false,
      rolreplication: false,
    });
  });

  it('podu_app reads admins, and every write to admins is refused, even with the owner setting', async () => {
    expect(await asApp(c, `select * from admins`)).toBeNull();
    expect(await one(c, `select string_agg(privilege_type, ',' order by privilege_type) as p from information_schema.role_table_grants where grantee = 'podu_app' and table_name = 'admins'`)).toEqual({ p: 'SELECT' });
    for (const q of [
      `insert into admins (provider, provider_account_id, user_id, note) values ('github', '77', 77, 'me')`,
      `update admins set note = 'x'`,
      `delete from admins`,
      `truncate admins`,
      `BEGIN; SET LOCAL podu.allow_admin_change = 'on'; insert into admins (provider, provider_account_id, user_id, note) values ('github', '77', 77, 'me'); COMMIT;`,
      `BEGIN; SET LOCAL podu.allow_admin_change = 'on'; update admins set user_id = 77; COMMIT;`,
      `BEGIN; SET LOCAL podu.allow_admin_change = 'on'; delete from admins; COMMIT;`,
      `BEGIN; SET LOCAL podu.allow_admin_change = 'on'; truncate admins cascade; COMMIT;`,
    ])
      expect(await asApp(c, q), q).toMatch(/permission denied/);
    expect((await c.query(`select provider_account_id, user_id::text from admins`)).rows).toEqual([{ provider_account_id: String(OWNER), user_id: String(OWNER) }]);
  });

  it('podu_app can not take a role, change the guard or make tables', async () => {
    expect(await asApp(c, `drop trigger admins_guard_rows on admins`)).toMatch(/must be owner|permission denied/);
    expect(await asApp(c, `alter table admins disable trigger all`)).toMatch(/must be owner|permission denied/);
    expect(await asApp(c, `create table sneaky (id int)`)).toMatch(/permission denied/);
    // podu_app is a member of no other role. (SET ROLE itself can't be tested here: PGlite's session user is a superuser.)
    expect(await one(c, `select count(*)::int as n from pg_auth_members m join pg_roles r on r.oid = m.member where r.rolname = 'podu_app'`)).toEqual({ n: 0 });
  });

  it('podu_app writes the app tables: users, provider_accounts, pods, admin_sessions; and takes ids from the sequences', async () => {
    expect(
      await asApp(
        c,
        `insert into users (id, login, gh_created_at) values (nextval('users_local_id_seq'), 'gl-user', now());
         insert into provider_accounts (user_id, provider, provider_account_id, login, account_created_at) values (currval('users_local_id_seq'), 'gitlab', '555', 'gl-user', now());
         update users set login = 'gl-user-2' where id = currval('users_local_id_seq');
         insert into pods (name, user_id, status, reserved_until, records) values ('app-role-pod', 77, 'reserved', now(), '{}');
         update pods set description = 'x' where name = 'app-role-pod';
         delete from pods where name = 'app-role-pod';
         insert into admin_sessions (token_hash, provider, provider_account_id, expires_at) values ('${HASH('a')}', 'github', '${OWNER}', now() + interval '1 hour');
         update admin_sessions set last_seen_at = now() where token_hash = '${HASH('a')}';
         delete from admin_sessions where token_hash = '${HASH('a')}';
         select u.id from users u join admins a on a.user_id = u.id for update of u;`,
      ),
    ).toBeNull();
    expect(await one(c, `select u.login, (u.id >= 1000000000000000) as local from users u join provider_accounts p on p.user_id = u.id where p.provider = 'gitlab'`)).toEqual({ login: 'gl-user-2', local: true });
    // An admin session for an account not in admins is refused by the key, whoever writes it.
    expect(await asApp(c, `insert into admin_sessions (token_hash, provider, provider_account_id, expires_at) values ('${HASH('b')}', 'github', '77', now())`)).toMatch(/foreign key/);
    // No setval: ids can't be moved.
    expect(await asApp(c, `select setval('users_local_id_seq', 1000000000000000)`)).toMatch(/permission denied/);
  });

  it('a table a later migration makes (as the same owner) is writable by podu_app; admins stays read only', async () => {
    await c.exec(`create table later_table (id bigserial primary key, v text)`);
    expect(await asApp(c, `insert into later_table (v) values ('x'); update later_table set v = 'y'; delete from later_table;`)).toBeNull();
    await c.exec(withPassword);
    expect(await asApp(c, `delete from admins`)).toMatch(/permission denied/);
    await c.exec(`drop table later_table`);
  });

  it('with row level security on every table: one policy per table, admins read only, and a table without its policy shows no rows', async () => {
    expect(await one(c, `select count(*)::int as n from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relrowsecurity`)).toEqual({ n: 0 });
    expect(
      await one(c, `select count(*)::int as n from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r', 'p')
        and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname and p.policyname = 'podu_app_all')`),
    ).toEqual({ n: 0 });
    expect(await one(c, `select cmd, roles::text from pg_policies where tablename = 'admins' and policyname = 'podu_app_all'`)).toEqual({ cmd: 'SELECT', roles: '{podu_app}' });
    // The policy lets rows through; the grants still refuse every write to admins.
    expect(await countAs(c, 'admins')).toBe(1);
    for (const q of [`insert into admins (provider, provider_account_id, user_id, note) values ('github', '77', 77, 'me')`, `update admins set note = 'x'`, `delete from admins`])
      expect(await asApp(c, `BEGIN; SET LOCAL podu.allow_admin_change = 'on'; ${q}; COMMIT;`), q).toMatch(/permission denied/);
    // A later table with row level security on (as every migration must leave it) is closed until the script runs again.
    await c.exec(`create table later_rls (id bigserial primary key, v text); alter table later_rls enable row level security; insert into later_rls (v) values ('owner row')`);
    const seen = () => countAs(c, 'later_rls');
    expect(await seen()).toBe(0);
    expect(await asApp(c, `insert into later_rls (v) values ('app row')`)).toMatch(/row-level security/);
    await c.exec(withPassword);
    expect(await seen()).toBe(1);
    expect(await asApp(c, `insert into later_rls (v) values ('app row')`)).toBeNull();
    await c.exec(`drop table later_rls`);
  });
});

describe('app-role-undo.sql', () => {
  it('removes the grants, the default privileges and the role; running it again is fine', async () => {
    await c.exec(UNDO);
    expect(await one(c, `select count(*)::int as n from pg_policies where policyname = 'podu_app_all'`)).toEqual({ n: 0 });
    expect(await one(c, `select count(*)::int as n from pg_roles where rolname = 'podu_app'`)).toEqual({ n: 0 });
    expect(await one(c, `select count(*)::int as n from pg_default_acl where defaclacl::text like '%podu_app%'`)).toEqual({ n: 0 });
    await c.exec(UNDO);
  });
});
