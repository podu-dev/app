CREATE TABLE "dns_records" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"pod_id" bigint NOT NULL,
	"type" text NOT NULL,
	"name" text NOT NULL,
	"value" text NOT NULL,
	"written_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "dns_records_type_check" CHECK ("dns_records"."type" in ('CNAME','A','MX','TXT','NS'))
);
--> statement-breakpoint
CREATE TABLE "name_requests" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"user_id" bigint NOT NULL,
	"reason" text NOT NULL,
	"host" text NOT NULL,
	"records" jsonb NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"decided_by" text,
	"decision_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "name_requests_name_check" CHECK ("name_requests"."name" ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])$'),
	CONSTRAINT "name_requests_status_check" CHECK ("name_requests"."status" in ('open','approved','rejected'))
);
--> statement-breakpoint
CREATE TABLE "rate_limits" (
	"bucket" text NOT NULL,
	"key" text NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"hits" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "rate_limits_bucket_key_window_start_pk" PRIMARY KEY("bucket","key","window_start")
);
--> statement-breakpoint
ALTER TABLE "abuse_reports" ADD COLUMN "decided_by" text;--> statement-breakpoint
ALTER TABLE "abuse_reports" ADD COLUMN "decision_note" text;--> statement-breakpoint
ALTER TABLE "ns_requests" ADD COLUMN "decision_note" text;--> statement-breakpoint
ALTER TABLE "pods" ADD COLUMN "unresolved_since" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pods" ADD COLUMN "inactive_warned_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "pod_limit" integer;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "pod_limit_reason" text;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN "last_login_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "name_requests" ADD CONSTRAINT "name_requests_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "dns_records_rec_uq" ON "dns_records" USING btree ("type","name","value");--> statement-breakpoint
CREATE INDEX "dns_records_pod_idx" ON "dns_records" USING btree ("pod_id");--> statement-breakpoint
CREATE UNIQUE INDEX "name_requests_one_open" ON "name_requests" USING btree ("name") WHERE "name_requests"."status" = 'open';--> statement-breakpoint
CREATE INDEX "name_requests_user_idx" ON "name_requests" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "abuse_reports_resolved_idx" ON "abuse_reports" USING btree ("resolved_at");--> statement-breakpoint
CREATE INDEX "audit_created_idx" ON "audit_log" USING btree ("created_at");--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_pod_limit_check" CHECK ("users"."pod_limit" between 0 and 100);--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_pod_limit_reason_check" CHECK ("users"."pod_limit" is null or "users"."pod_limit_reason" is not null);