CREATE TABLE "abuse_reports" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"pod_name" text NOT NULL,
	"reason" text NOT NULL,
	"details" text NOT NULL,
	"reporter_email" text,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "abuse_reports_status_check" CHECK ("abuse_reports"."status" in ('open','actioned','dismissed'))
);
--> statement-breakpoint
CREATE TABLE "audit_log" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"actor" text NOT NULL,
	"action" text NOT NULL,
	"pod_name" text,
	"before" jsonb,
	"after" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ns_requests" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"pod_id" bigint NOT NULL,
	"nameservers" text[] NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"decided_by" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "ns_requests_status_check" CHECK ("ns_requests"."status" in ('open','approved','rejected'))
);
--> statement-breakpoint
CREATE TABLE "pods" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"user_id" bigint NOT NULL,
	"host" text NOT NULL,
	"description" text,
	"records" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"dns_synced_at" timestamp with time zone,
	"dns_error" text,
	"broken_since" timestamp with time zone,
	"last_scan" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pods_name_unique" UNIQUE("name"),
	CONSTRAINT "pods_name_check" CHECK ("pods"."name" ~ '^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])$'),
	CONSTRAINT "pods_status_check" CHECK ("pods"."status" in ('pending','active','broken','suspended'))
);
--> statement-breakpoint
CREATE TABLE "reserved_names" (
	"name" text PRIMARY KEY NOT NULL,
	"reason" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" bigint PRIMARY KEY NOT NULL,
	"login" text NOT NULL,
	"email" text,
	"gh_created_at" timestamp with time zone NOT NULL,
	"is_admin" boolean DEFAULT false NOT NULL,
	"banned_at" timestamp with time zone,
	"ban_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ns_requests" ADD CONSTRAINT "ns_requests_pod_id_pods_id_fk" FOREIGN KEY ("pod_id") REFERENCES "public"."pods"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pods" ADD CONSTRAINT "pods_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_pod_idx" ON "audit_log" USING btree ("pod_name","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "ns_requests_one_open" ON "ns_requests" USING btree ("pod_id") WHERE "ns_requests"."status" = 'open';--> statement-breakpoint
CREATE INDEX "pods_user_idx" ON "pods" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "pods_status_idx" ON "pods" USING btree ("status");