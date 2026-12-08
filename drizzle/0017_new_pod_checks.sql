-- New-pod checks. Additive only: two nullable pods columns (no rewrite, no default to fill) and a new monthly spend
-- table. retargeted_at: the last owner edit that changed a pointed pod's @ CNAME or A values (the scan treats the pod as
-- new again for a week). ai_check: the latest AI page check of a pod in its first week (flags for admin review only).
-- ai_usage: AI page check calls, tokens and cost per calendar month (UTC), read for the monthly cap. Safe to run again.
CREATE TABLE IF NOT EXISTS "ai_usage" (
	"month" text PRIMARY KEY NOT NULL,
	"calls" integer DEFAULT 0 NOT NULL,
	"input_tokens" bigint DEFAULT 0 NOT NULL,
	"output_tokens" bigint DEFAULT 0 NOT NULL,
	"cost_micro_usd" bigint DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_usage_month_check" CHECK ("ai_usage"."month" ~ '^[0-9]{4}-[0-9]{2}$')
);
--> statement-breakpoint
ALTER TABLE "pods" ADD COLUMN IF NOT EXISTS "retargeted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pods" ADD COLUMN IF NOT EXISTS "ai_check" jsonb;
