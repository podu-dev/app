-- Whether users.email was written from a provider-verified address. Additive only: every existing row stays false, since
-- the GitHub-only sign-in stored the profile email without checking it was verified. Linking a new sign-in account by
-- email only matches rows where this is true; a row turns true when its own first sign-in account signs in again with a
-- verified email.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "email_verified" boolean DEFAULT false NOT NULL;
