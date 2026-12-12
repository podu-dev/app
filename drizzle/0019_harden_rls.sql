-- Defence in depth for the Supabase database. The app and migrations connect as the owner of every public table, and
-- an owner skips row level security unless it is forced (it is not forced here), so the app sees no change. Without
-- policies, any other role sees no rows, even with a grant.
-- Locks: ENABLE ROW LEVEL SECURITY takes a short ACCESS EXCLUSIVE lock on each table it changes (no rewrite, catalog
-- only), held until the migration commits; tables that already have it are skipped, so a re-run takes no table lock.
-- lock_timeout makes the migration fail fast rather than queue app queries behind it; just run it again then.
-- REVOKE, ALTER DEFAULT PRIVILEGES and ALTER FUNCTION change the catalog only. Safe to run again.
-- Undo: ALTER TABLE <t> DISABLE ROW LEVEL SECURITY per table (keep it on pods, which had it before);
-- ALTER FUNCTION public.admins_guard() RESET search_path. The revokes need no undo: the app never used those roles.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
DO $$
DECLARE t record;
BEGIN
  FOR t IN
    SELECT n.nspname, c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity
    ORDER BY c.relname
  LOOP
    EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', t.nspname, t.relname);
  END LOOP;
END $$;--> statement-breakpoint
-- The Supabase API roles get nothing in public, now or for tables made later. Only where those roles exist.
DO $$
DECLARE r text;
BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon', 'authenticated') ORDER BY rolname LOOP
    EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM %I', r);
    EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM %I', r);
    EXECUTE format('REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM %I', r);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'postgres') THEN
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON SEQUENCES FROM %I', r);
      EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM %I', r);
    END IF;
  END LOOP;
END $$;--> statement-breakpoint
-- The guard only calls built-ins (pg_catalog is always searched), so an empty search_path changes nothing it does.
ALTER FUNCTION public.admins_guard() SET search_path = '';--> statement-breakpoint
SET LOCAL lock_timeout = DEFAULT;
