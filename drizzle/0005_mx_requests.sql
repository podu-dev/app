CREATE TABLE "mx_requests" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"pod_id" bigint NOT NULL,
	"mail_servers" jsonb NOT NULL,
	"provider" text NOT NULL,
	"reason" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"decided_by" text,
	"decision_note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "mx_requests_status_check" CHECK ("mx_requests"."status" in ('open','approved','rejected'))
);
--> statement-breakpoint
ALTER TABLE "mx_requests" ADD CONSTRAINT "mx_requests_pod_id_pods_id_fk" FOREIGN KEY ("pod_id") REFERENCES "public"."pods"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "mx_requests_one_open" ON "mx_requests" USING btree ("pod_id") WHERE "mx_requests"."status" = 'open';