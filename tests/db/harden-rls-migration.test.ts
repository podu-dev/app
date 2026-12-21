/**
 * Migration 0019: row level security on every public table (not forced, so the owner the app connects as is not
 * affected), nothing for the Supabase API roles anon and authenticated, now or for later tables, and an empty
 * search_path on admins_guard with its behaviour unchanged. PGlite runs as a superuser, which skips row level security,
 * so the app flow below runs as a plain role that owns the tables, the way the app's connection does in production.
 * This check also fails when a later migration adds a table without row level security.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import type { PGlite } from '@electric-sql/pglite';
import { eq } from 'drizzle-orm';
import { createTestDbAt } from '../helpers/db';
import { FakeDnsProvider } from '@/lib/dns/fake';
import { pods, users } from '@/db/schema';
import type { Db } from '@/db/client';
import { claimPod, updatePod, type Deps } from '@/lib/pods/service';

const SQL = readFileSync('drizzle/0019_harden_rls.sql', 'utf8');
const rows = async <T>(c: PGlite, q: string): Promise<T[]> => (await c.query<T>(q)).rows;
const tables = (c: PGlite) =>
  rows<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
    c,
    `select c.relname, c.relrowsecurity, c.relforcerowsecurity from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p') order by c.relname`,
  );
/** Runs SQL; returns the error message or null. */
async function attempt(c: PGlite, q: string): Promise<string | null> {
  try {
    await c.exec(q);
    return null;
  } catch (e) {
    await c.exec('ROLLBACK').catch(() => {});
    return e instanceof Error ? e.message : String(e);
  }
}

describe('migration 0019 on a fresh database (no Supabase roles)', () => {
  let c: PGlite;
  let db: Db;
  beforeAll(async () => {
    const at = await createTestDbAt(-1);
    await at.migrateRest();
    c = at.client;
    db = at.db;
  });

  it('every public table has row level security on, none forced', async () => {
    const all = await tables(c);
    expect(all.length).toBeGreaterThan(15);
    expect(all.map((t) => t.relname)).toEqual(expect.arrayContaining(['pods', 'users', 'admins', 'pod_ddns_tokens', 'audit_log']));
    expect(all.filter((t) => !t.relrowsecurity || t.relforcerowsecurity)).toEqual([]);
  });

  it('the role-guarded block did nothing: no Supabase roles, no default privilege entries', async () => {
    expect(await rows(c, `select rolname from pg_roles where rolname in ('anon', 'authenticated')`)).toEqual([]);
    expect(await rows(c, `select defaclrole from pg_default_acl`)).toEqual([]);
  });

  it('admins_guard has an empty search_path and still guards admins', async () => {
    expect(await rows(c, `select proconfig from pg_proc where proname = 'admins_guard'`)).toEqual([{ proconfig: ['search_path=""'] }]);
    await c.query(`insert into users (id, login, gh_created_at) values (5001, 'own', now()), (5002, 'other', now())`);
    for (const q of [`insert into admins (provider, provider_account_id, user_id, note) values ('github', '5002', 5002, 'x')`, `truncate admins cascade`])
      expect(await attempt(c, q), q).toMatch(/admins can only be changed by the owner/);
    expect(await attempt(c, `BEGIN; SET LOCAL podu.allow_admin_change = 'on'; insert into admins (provider, provider_account_id, user_id, note) values ('github', '5001', 5001, 'owner'); COMMIT;`)).toBeNull();
    // Row triggers fire only on rows, so update and delete are checked once there is one.
    for (const q of [`update admins set note = 'x'`, `delete from admins`, `truncate admins cascade`])
      expect(await attempt(c, q), q).toMatch(/admins can only be changed by the owner/);
    expect(await attempt(c, `BEGIN; SET LOCAL podu.allow_admin_change = 'on'; update admins set note = 'changed'; COMMIT;`)).toBeNull();
    expect(await rows(c, `select provider_account_id, note from admins`)).toEqual([{ provider_account_id: '5001', note: 'changed' }]);
    // The setting ends with its transaction.
    expect(await attempt(c, `delete from admins`)).toMatch(/admins can only be changed by the owner/);
  });

  it('running the migration again changes nothing', async () => {
    const before = await tables(c);
    expect(await attempt(c, `BEGIN; ${SQL}; COMMIT;`)).toBeNull();
    expect(await tables(c)).toEqual(before);
    expect(await rows(c, `select proconfig from pg_proc where proname = 'admins_guard'`)).toEqual([{ proconfig: ['search_path=""'] }]);
  });

  it('a table owner that is not a superuser runs the app flow as before; other roles see no rows', async () => {
    await c.exec(`
      CREATE ROLE podu_owner_t NOLOGIN NOSUPERUSER NOBYPASSRLS;
      CREATE ROLE outsider_t NOLOGIN NOSUPERUSER NOBYPASSRLS;
      GRANT USAGE ON SCHEMA public TO podu_owner_t, outsider_t;
      DO $$ DECLARE t record; BEGIN
        FOR t IN SELECT c.relname, c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'S') ORDER BY c.relkind DESC LOOP
          BEGIN
            EXECUTE format('ALTER %s public.%I OWNER TO podu_owner_t', CASE WHEN t.relkind = 'S' THEN 'SEQUENCE' ELSE 'TABLE' END, t.relname);
          EXCEPTION WHEN feature_not_supported OR object_not_in_prerequisite_state THEN NULL; -- sequences owned by a table move with it
          END;
        END LOOP;
      END $$;
      GRANT SELECT ON pods TO outsider_t;
    `);
    expect(await rows(c, `select count(*)::int as n from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind in ('r','p','S') and pg_get_userbyid(c.relowner) <> 'podu_owner_t'`)).toEqual([{ n: 0 }]);

    const START = new Date('2027-04-01T12:00:00Z');
    const deps = { db, dns: new FakeDnsProvider(), now: () => START } as Deps;
    const user = { id: 5100, login: 'rlsowner' };
    await c.exec('SET ROLE podu_owner_t');
    try {
      await db.insert(users).values({ id: user.id, login: user.login, ghCreatedAt: new Date(START.getTime() - 400 * 86_400_000) });
      expect(await claimPod(deps, user, { name: 'rlshome' })).toMatchObject({ ok: true });
      expect(await updatePod(deps, user, 'rlshome', { host: 'server', target: '8.8.4.10' })).toMatchObject({ ok: true });
      const [p] = await db.select().from(pods).where(eq(pods.name, 'rlshome'));
      expect(p).toMatchObject({ userId: user.id, records: { '@': { A: ['8.8.4.10'] } } });
    } finally {
      await c.exec('RESET ROLE');
    }
    await c.exec('SET ROLE outsider_t');
    try {
      expect(await rows(c, `select count(*)::int as n from pods`)).toEqual([{ n: 0 }]);
    } finally {
      await c.exec('RESET ROLE');
    }
    expect(await rows(c, `select count(*)::int as n from pods`)).toEqual([{ n: 1 }]);
  });
});

describe('migration 0019 where the Supabase roles exist with grants', () => {
  let c: PGlite;
  beforeAll(async () => {
    const at = await createTestDbAt(18);
    c = at.client;
    // What a Supabase project starts with: the API roles get everything in public, now and for later objects.
    await c.exec(`
      CREATE ROLE anon NOLOGIN;
      CREATE ROLE authenticated NOLOGIN;
      GRANT USAGE ON SCHEMA public TO anon, authenticated;
      GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated;
      GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO anon, authenticated;
      GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO anon, authenticated;
      ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated;
      ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated;
      ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO anon, authenticated;
    `);
    expect(await rows(c, `select count(*)::int as n from information_schema.role_table_grants where grantee in ('anon', 'authenticated')`)).not.toEqual([{ n: 0 }]);
    await c.query(`insert into users (id, login, gh_created_at) values (6001, 'someone', now())`);
    await c.query(`insert into pods (id, name, user_id, host, records, status) values (1, 'home', 6001, 'server', '{"@":{"A":["203.0.113.10"]}}', 'active')`);
    await at.migrateRest();
  });

  it('anon and authenticated keep no table, sequence or function privilege in public', async () => {
    expect(await rows(c, `select table_name, grantee from information_schema.role_table_grants where grantee in ('anon', 'authenticated')`)).toEqual([]);
    for (const r of ['anon', 'authenticated']) {
      expect(
        await rows(c, `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'S'
          and (has_sequence_privilege('${r}', c.oid, 'USAGE') or has_sequence_privilege('${r}', c.oid, 'SELECT') or has_sequence_privilege('${r}', c.oid, 'UPDATE'))`),
      ).toEqual([]);
      expect(await rows(c, `select has_function_privilege('${r}', 'public.admins_guard()', 'EXECUTE') as x`)).toEqual([{ x: false }]);
    }
  });

  it('a SELECT as anon is denied', async () => {
    await c.exec('SET ROLE anon');
    try {
      await expect(c.query(`select * from pods`)).rejects.toThrow(/permission denied/);
    } finally {
      await c.exec('RESET ROLE');
    }
  });

  it('tables made later stay closed to them', async () => {
    expect(await rows(c, `select defaclobjtype, defaclacl::text from pg_default_acl d join pg_namespace n on n.oid = d.defaclnamespace where n.nspname = 'public'`)).toEqual(
      expect.not.arrayContaining([expect.objectContaining({ defaclacl: expect.stringMatching(/anon|authenticated/) })]),
    );
    await c.exec(`create table public.later_t (id int)`);
    expect(await rows(c, `select has_table_privilege('anon', 'public.later_t', 'SELECT') as a, has_table_privilege('authenticated', 'public.later_t', 'INSERT') as b`)).toEqual([
      { a: false, b: false },
    ]);
    await c.exec(`drop table public.later_t`);
  });

  it('even a grant given by mistake shows no rows: row level security is on without policies', async () => {
    await c.exec(`GRANT SELECT ON pods TO anon`);
    await c.exec('SET ROLE anon');
    try {
      expect(await rows(c, `select count(*)::int as n from pods`)).toEqual([{ n: 0 }]);
    } finally {
      await c.exec('RESET ROLE');
      await c.exec(`REVOKE SELECT ON pods FROM anon`);
    }
    expect(await rows(c, `select count(*)::int as n from pods`)).toEqual([{ n: 1 }]);
  });

  it('every public table has row level security on, none forced', async () => {
    expect((await tables(c)).filter((t) => !t.relrowsecurity || t.relforcerowsecurity)).toEqual([]);
  });
});
