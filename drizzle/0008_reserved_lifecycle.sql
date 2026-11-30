ALTER TABLE "pods" DROP CONSTRAINT "pods_status_check";--> statement-breakpoint
ALTER TABLE "name_requests" ALTER COLUMN "host" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "name_requests" ALTER COLUMN "records" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "pods" ALTER COLUMN "host" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "pods" ADD COLUMN "reserved_until" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pods" ADD COLUMN "reminder7_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pods" ADD COLUMN "reminder1_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "pods" ADD COLUMN "pointed_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "pods_reserved_until_idx" ON "pods" USING btree ("reserved_until") WHERE "pods"."status" = 'reserved';--> statement-breakpoint
ALTER TABLE "pods" ADD CONSTRAINT "pods_host_check" CHECK ("pods"."host" is not null or "pods"."status" in ('reserved','suspended','deleting'));--> statement-breakpoint
ALTER TABLE "pods" ADD CONSTRAINT "pods_reserved_until_check" CHECK ("pods"."status" <> 'reserved' or "pods"."reserved_until" is not null);--> statement-breakpoint
ALTER TABLE "pods" ADD CONSTRAINT "pods_status_check" CHECK ("pods"."status" in ('reserved','pending','active','broken','suspended','deleting'));