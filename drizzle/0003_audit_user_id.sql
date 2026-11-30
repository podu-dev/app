ALTER TABLE "audit_log" ADD COLUMN "user_id" bigint;--> statement-breakpoint
CREATE INDEX "audit_user_idx" ON "audit_log" USING btree ("user_id","created_at");