CREATE TABLE "cron_runs" (
	"job" text PRIMARY KEY NOT NULL,
	"last_started_at" timestamp with time zone,
	"last_ok_at" timestamp with time zone,
	"last_error_at" timestamp with time zone,
	"last_error" text,
	"last_summary" jsonb
);
--> statement-breakpoint
CREATE TABLE "desk_outbox" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"report_id" bigint NOT NULL,
	"kind" text NOT NULL,
	"body" jsonb NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"first_attempt_at" timestamp with time zone,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"sent_at" timestamp with time zone,
	"gave_up_at" timestamp with time zone,
	"last_error" text,
	"alerted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "desk_outbox_kind_check" CHECK ("desk_outbox"."kind" in ('report','status'))
);
--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "notify_health" boolean DEFAULT true NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "desk_outbox_report_kind_uq" ON "desk_outbox" USING btree ("report_id","kind");--> statement-breakpoint
CREATE INDEX "desk_outbox_due_idx" ON "desk_outbox" USING btree ("next_attempt_at") WHERE "desk_outbox"."sent_at" is null and "desk_outbox"."gave_up_at" is null;