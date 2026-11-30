CREATE TABLE "announcements" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"tone" text DEFAULT 'info' NOT NULL,
	"title" text NOT NULL,
	"body" text DEFAULT '' NOT NULL,
	"link_text" text,
	"link_url" text,
	"where" text DEFAULT 'both' NOT NULL,
	"audience" text DEFAULT 'everyone' NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"show_once" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_by" text,
	"updated_by" text,
	CONSTRAINT "announcements_kind_check" CHECK ("announcements"."kind" in ('bar','popup')),
	CONSTRAINT "announcements_tone_check" CHECK ("announcements"."tone" in ('info','warning')),
	CONSTRAINT "announcements_where_check" CHECK ("announcements"."where" in ('dash','www','both')),
	CONSTRAINT "announcements_audience_check" CHECK ("announcements"."audience" in ('everyone','signed_in','admins')),
	CONSTRAINT "announcements_title_check" CHECK (char_length("announcements"."title") between 1 and 80),
	CONSTRAINT "announcements_body_check" CHECK (char_length("announcements"."body") <= 300),
	CONSTRAINT "announcements_link_text_check" CHECK ("announcements"."link_text" is null or char_length("announcements"."link_text") between 1 and 60),
	CONSTRAINT "announcements_link_url_check" CHECK ("announcements"."link_url" is null or ("announcements"."link_url" like 'https://%' and char_length("announcements"."link_url") <= 500)),
	CONSTRAINT "announcements_link_pair_check" CHECK (("announcements"."link_text" is null) = ("announcements"."link_url" is null)),
	CONSTRAINT "announcements_dates_check" CHECK ("announcements"."starts_at" is null or "announcements"."ends_at" is null or "announcements"."ends_at" > "announcements"."starts_at")
);
--> statement-breakpoint
INSERT INTO "announcements" ("kind", "tone", "title", "body", "where", "audience", "enabled", "show_once", "created_by", "updated_by") VALUES ('bar', 'info', 'Podu opens on 9 February 2027.', 'You can look around; claiming opens on launch day.', 'both', 'everyone', true, false, 'system', 'system');--> statement-breakpoint
INSERT INTO "announcements" ("kind", "tone", "title", "body", "where", "audience", "enabled", "show_once", "created_by", "updated_by") VALUES ('popup', 'info', 'Podu opens on 9 February 2027', 'You can look around; claiming opens on launch day.', 'both', 'everyone', true, true, 'system', 'system');
