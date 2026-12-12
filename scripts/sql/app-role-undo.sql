-- Removes the podu_app role made by scripts/sql/app-role.sql: its policies, its grants, its default privileges and the
-- role itself.
-- Run as the database owner (Supabase: SQL editor), the same role that ran app-role.sql. FIRST switch the app's
-- DATABASE_URL back to the owner connection and redeploy, or the app loses its database. Safe to run when the role
-- does not exist.
DO $$
DECLARE t record;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'podu_app') THEN
    FOR t IN SELECT tablename FROM pg_policies WHERE schemaname = 'public' AND policyname = 'podu_app_all' ORDER BY tablename LOOP
      EXECUTE format('DROP POLICY podu_app_all ON public.%I', t.tablename);
    END LOOP;
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM podu_app';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM podu_app';
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM podu_app';
    EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM podu_app';
    EXECUTE 'REVOKE ALL ON SCHEMA public FROM podu_app';
    EXECUTE 'DROP ROLE podu_app';
  END IF;
END $$;
