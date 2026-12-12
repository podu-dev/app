-- Pointing write counter. Additive only: one pods column with a constant default (no table rewrite, existing pods get 0).
-- Every write that sets a pod's records (an owner's edit, an automatic IP update, an MX or NS approval) adds one; a
-- write whose DNS change is refused restores the old records only while the counter is still its own, so a later save
-- of the same records is never undone.
-- lock_timeout makes the migration fail fast rather than queue app queries behind it; just run it again then.
-- Safe to run again.
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
ALTER TABLE "pods" ADD COLUMN IF NOT EXISTS "point_seq" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
SET LOCAL lock_timeout = DEFAULT;
