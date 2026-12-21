-- Sign-in through more than one provider, and admins kept in the database. Additive only, and safe both on a database
-- that already has the admins tables (made by hand with the same definitions) and on a fresh one.
-- Ids for users whose first sign-in is not GitHub: from 10^15 up, never colliding with GitHub ids (users.id keeps no default).
CREATE SEQUENCE IF NOT EXISTS "public"."users_local_id_seq" INCREMENT BY 1 MINVALUE 1000000000000000 MAXVALUE 9007199254740991 START WITH 1000000000000000 CACHE 1;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "provider_accounts" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"user_id" bigint NOT NULL,
	"provider" text NOT NULL,
	"provider_account_id" text NOT NULL,
	"login" text NOT NULL,
	"account_created_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_login_at" timestamp with time zone,
	CONSTRAINT "provider_accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "provider_accounts_provider_check" CHECK ("provider_accounts"."provider" in ('github','gitlab','google')),
	CONSTRAINT "provider_accounts_provider_account_id_check" CHECK ("provider_accounts"."provider_account_id" ~ '^[0-9]{1,32}$')
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "provider_accounts_provider_account_uq" ON "provider_accounts" USING btree ("provider","provider_account_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "provider_accounts_user_idx" ON "provider_accounts" USING btree ("user_id");--> statement-breakpoint
-- Every existing user signed in with GitHub, and users.id is that GitHub id.
INSERT INTO "provider_accounts" ("user_id", "provider", "provider_account_id", "login", "account_created_at", "last_login_at")
SELECT "id", 'github', "id"::text, "login", "gh_created_at", "last_login_at" FROM "users"
ON CONFLICT DO NOTHING;--> statement-breakpoint
-- The admins tables, word for word as applied by hand (without its BEGIN/COMMIT: the migrator runs in one transaction).
CREATE TABLE IF NOT EXISTS admins (
  provider            text        NOT NULL CHECK (provider IN ('github', 'gitlab', 'google')),
  provider_account_id text        NOT NULL CHECK (provider_account_id ~ '^[0-9]{1,32}$'),
  user_id             bigint      NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  note                text        NOT NULL CHECK (length(note) BETWEEN 1 AND 500),
  created_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, provider_account_id)
);--> statement-breakpoint
CREATE TABLE IF NOT EXISTS admin_sessions (
  token_hash          text        PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  provider            text        NOT NULL,
  provider_account_id text        NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  last_seen_at        timestamptz NOT NULL DEFAULT now(),
  expires_at          timestamptz NOT NULL,
  FOREIGN KEY (provider, provider_account_id) REFERENCES admins(provider, provider_account_id) ON DELETE CASCADE
);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS admin_sessions_account_idx ON admin_sessions (provider, provider_account_id);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS admin_sessions_expires_idx ON admin_sessions (expires_at);--> statement-breakpoint
-- Only the owner can change admins: every write needs SET LOCAL podu.allow_admin_change = 'on' in the same transaction.
CREATE OR REPLACE FUNCTION admins_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF coalesce(current_setting('podu.allow_admin_change', true), '') <> 'on' THEN
    RAISE EXCEPTION 'admins can only be changed by the owner with raw SQL (SET LOCAL podu.allow_admin_change = ''on'')';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;--> statement-breakpoint
DROP TRIGGER IF EXISTS admins_guard_rows ON admins;--> statement-breakpoint
CREATE TRIGGER admins_guard_rows BEFORE INSERT OR UPDATE OR DELETE ON admins FOR EACH ROW EXECUTE FUNCTION admins_guard();--> statement-breakpoint
DROP TRIGGER IF EXISTS admins_guard_truncate ON admins;--> statement-breakpoint
CREATE TRIGGER admins_guard_truncate BEFORE TRUNCATE ON admins FOR EACH STATEMENT EXECUTE FUNCTION admins_guard();--> statement-breakpoint
-- The Supabase API roles get nothing on Podu tables (the app connects directly, never through the API).
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated';
    EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated';
    EXECUTE 'REVOKE ALL ON FUNCTION admins_guard() FROM anon, authenticated';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated';
  END IF;
END $$;--> statement-breakpoint
REVOKE ALL ON FUNCTION admins_guard() FROM PUBLIC;--> statement-breakpoint
-- Seed the owner (the owner's GitHub account), only where that user exists (a fresh database has no users yet; the owner adds
-- the row by hand after the first sign-in there). The permission is switched off again straight after, so it never
-- reaches a later migration that runs in the same transaction.
SET LOCAL podu.allow_admin_change = 'on';--> statement-breakpoint
INSERT INTO admins (provider, provider_account_id, user_id, note)
SELECT 'github', '108043975', 108043975, 'Owner, seeded 2026-11-25'
WHERE EXISTS (SELECT 1 FROM users WHERE id = 108043975)
ON CONFLICT DO NOTHING;--> statement-breakpoint
SET LOCAL podu.allow_admin_change = 'off';
