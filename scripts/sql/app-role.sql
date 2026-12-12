-- podu_app: the database role the app connects as. It can read and write every Podu table it needs, but it can only
-- READ the admins table: no INSERT, UPDATE, DELETE or TRUNCATE there, ever. So no bug, injected SQL or stolen app
-- connection string can make anyone an admin. Migrations keep using the owner connection (the role that owns the tables).
--
-- How to run: as the database owner (Supabase: SQL editor, which runs as `postgres`), after every migration is applied.
-- 1. Replace CHANGE-ME-choose-a-password below with a long random password you choose (at least 16 characters). The
--    script refuses to run while the placeholder is still there. Never commit the real password.
-- 2. Run the whole file. It is safe to run again (after a later migration adds a table, run it again so the new table
--    gets its grants; it also sets the password again).
-- 3. Point the app at it: DATABASE_URL with user `podu_app` (Supabase transaction pooler: `podu_app.<project-ref>`).
-- To undo: scripts/sql/app-role-undo.sql.

DO $$
DECLARE
  pw text := 'CHANGE-ME-choose-a-password';
BEGIN
  IF pw LIKE 'CHANGE-ME%' OR length(pw) < 16 THEN
    RAISE EXCEPTION 'Replace CHANGE-ME-choose-a-password with a password you choose (at least 16 characters) before running this script';
  END IF;
  -- A new role has no superuser, createdb, createrole, replication or bypassrls rights by default; none are given.
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'podu_app') THEN
    EXECUTE format('CREATE ROLE podu_app LOGIN PASSWORD %L', pw);
  ELSE
    EXECUTE format('ALTER ROLE podu_app WITH LOGIN PASSWORD %L', pw);
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'podu_app' AND (rolsuper OR rolbypassrls OR rolcreaterole OR rolcreatedb OR rolreplication)) THEN
    RAISE EXCEPTION 'podu_app has more rights than it should (superuser, bypassrls, createrole, createdb or replication): remove them first';
  END IF;
END $$;

-- Reach the tables, nothing else in the schema (no CREATE).
GRANT USAGE ON SCHEMA public TO podu_app;

-- Read and write the app's tables (users, provider_accounts, pods, requests, admin_sessions, journal, ...).
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO podu_app;
-- ...except admins: read only. Revoked after the broad grant above, and it must stay this way.
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON admins FROM podu_app;
GRANT SELECT ON admins TO podu_app;

-- Ids: nextval and currval on the id sequences (bigserial ids and users_local_id_seq). No setval.
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO podu_app;

-- Tables and sequences that later migrations create (as the same owner role that runs this script) get the same
-- grants. A new table is never admins, which already exists, so admins stays read only.
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO podu_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO podu_app;

-- Row level security is on for every table (migration 0019) and has no policies, so podu_app, which owns no table,
-- would see no rows. One policy per table lets it through: every row for the app's tables, reads only on admins (the
-- grants above still decide which commands it may run). A table a later migration adds gets its policy when this
-- script runs again. Policies that already exist are left as they are.
DO $$
DECLARE t record;
BEGIN
  FOR t IN
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
      AND NOT EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'public' AND p.tablename = c.relname AND p.policyname = 'podu_app_all')
    ORDER BY c.relname
  LOOP
    IF t.relname = 'admins' THEN
      EXECUTE 'CREATE POLICY podu_app_all ON public.admins FOR SELECT TO podu_app USING (true)';
    ELSE
      EXECUTE format('CREATE POLICY podu_app_all ON public.%I FOR ALL TO podu_app USING (true) WITH CHECK (true)', t.relname);
    END IF;
  END LOOP;
END $$;

-- Check (should list SELECT only):
-- SELECT privilege_type FROM information_schema.role_table_grants WHERE grantee = 'podu_app' AND table_name = 'admins';
