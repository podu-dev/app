ALTER TABLE "reserved_names" ADD COLUMN "action" text DEFAULT 'add' NOT NULL;--> statement-breakpoint
ALTER TABLE "reserved_names" ADD COLUMN "match" text DEFAULT 'token' NOT NULL;--> statement-breakpoint
ALTER TABLE "reserved_names" ADD COLUMN "created_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "reserved_names" ADD CONSTRAINT "reserved_names_action_check" CHECK ("reserved_names"."action" in ('add','allow'));--> statement-breakpoint
ALTER TABLE "reserved_names" ADD CONSTRAINT "reserved_names_match_check" CHECK ("reserved_names"."match" in ('exact','token','substring'));