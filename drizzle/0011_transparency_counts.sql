CREATE TABLE "transparency_counts" (
	"month" text NOT NULL,
	"action" text NOT NULL,
	"reason" text NOT NULL,
	"count" integer NOT NULL,
	CONSTRAINT "transparency_counts_month_action_reason_pk" PRIMARY KEY("month","action","reason"),
	CONSTRAINT "transparency_counts_action_check" CHECK ("transparency_counts"."action" in ('takedown','release')),
	CONSTRAINT "transparency_counts_count_check" CHECK ("transparency_counts"."count" > 0),
	CONSTRAINT "transparency_counts_month_check" CHECK ("transparency_counts"."month" ~ '^[0-9]{4}-[0-9]{2}$')
);
