-- The admins tables exactly as they were applied by hand to the production database, before migration 0013 existed.
-- Tests apply it to a database at migration 0012 and then run 0013 on top.
BEGIN;

CREATE TABLE IF NOT EXISTS admins (
  provider            text        NOT NULL CHECK (provider IN ('github', 'gitlab', 'google')),
  provider_account_id text        NOT NULL CHECK (provider_account_id ~ '^[0-9]{1,32}$'),
  user_id             bigint      NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  note                text        NOT NULL CHECK (length(note) BETWEEN 1 AND 500),
  created_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, provider_account_id)
);

CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash          text        PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  provider            text        NOT NULL,
  provider_account_id text        NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  last_seen_at        timestamptz NOT NULL DEFAULT now(),
  expires_at          timestamptz NOT NULL,
  FOREIGN KEY (provider, provider_account_id) REFERENCES admins(provider, provider_account_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS admin_sessions_account_idx ON admin_sessions (provider, provider_account_id);
CREATE INDEX IF NOT EXISTS admin_sessions_expires_idx ON admin_sessions (expires_at);

-- Only the owner can change admins: every write needs SET LOCAL podu.allow_admin_change = 'on' in the same transaction.
CREATE OR REPLACE FUNCTION admins_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF coalesce(current_setting('podu.allow_admin_change', true), '') <> 'on' THEN
    RAISE EXCEPTION 'admins can only be changed by the owner with raw SQL (SET LOCAL podu.allow_admin_change = ''on'')';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS admins_guard_rows ON admins;
CREATE TRIGGER admins_guard_rows BEFORE INSERT OR UPDATE OR DELETE ON admins FOR EACH ROW EXECUTE FUNCTION admins_guard();
DROP TRIGGER IF EXISTS admins_guard_truncate ON admins;
CREATE TRIGGER admins_guard_truncate BEFORE TRUNCATE ON admins FOR EACH STATEMENT EXECUTE FUNCTION admins_guard();

-- The Supabase API roles get nothing on Podu tables (the app connects directly, never through the API).
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated';
    EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated';
    EXECUTE 'REVOKE ALL ON FUNCTION admins_guard() FROM anon, authenticated';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated';
  END IF;
END $$;
REVOKE ALL ON FUNCTION admins_guard() FROM PUBLIC;

-- Seed the owner (the owner's GitHub account).
SET LOCAL podu.allow_admin_change = 'on';
INSERT INTO admins (provider, provider_account_id, user_id, note)
VALUES ('github', '108043975', 108043975, 'Owner, seeded 2026-11-25')
ON CONFLICT DO NOTHING;

COMMIT;
