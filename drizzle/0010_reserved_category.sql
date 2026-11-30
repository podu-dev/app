ALTER TABLE "reserved_names" ADD COLUMN "category" text;--> statement-breakpoint
-- Backfill, keeping every verdict as it was: until now an 'add' row had a category only when its WHOLE reason was exactly
-- a category word (case-sensitive, no trimming: buildOverrides compared with REASONS.includes(reason)). Only those rows
-- get the category; the reason stays as it is. Every other row ("generic: too common", "Brand", " brand") stays null,
-- which the policy reads as platform (blocked), as before.
UPDATE "reserved_names" SET "category" = "reason"
WHERE "action" = 'add'
  AND "reason" IN ('platform','technical','trust','brand','country','offensive','generic');--> statement-breakpoint
ALTER TABLE "reserved_names" ADD CONSTRAINT "reserved_names_category_check" CHECK ("reserved_names"."category" is null or ("reserved_names"."action" = 'add' and "reserved_names"."category" in ('platform','technical','trust','brand','country','offensive','generic')));
