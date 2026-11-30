CREATE TABLE "shared_txt" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"pod_id" bigint NOT NULL,
	"label" text NOT NULL,
	"value" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "shared_txt_sync" (
	"label" text PRIMARY KEY NOT NULL,
	"version" integer DEFAULT 0 NOT NULL,
	"applied_version" integer DEFAULT 0 NOT NULL,
	"lease_until" timestamp with time zone,
	"lease_owner" text,
	"alerted_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "shared_txt" ADD CONSTRAINT "shared_txt_pod_id_pods_id_fk" FOREIGN KEY ("pod_id") REFERENCES "public"."pods"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "shared_txt_label_value_uq" ON "shared_txt" USING btree ("label","value");--> statement-breakpoint
CREATE INDEX "shared_txt_label_idx" ON "shared_txt" USING btree ("label");--> statement-breakpoint
CREATE INDEX "shared_txt_pod_idx" ON "shared_txt" USING btree ("pod_id");