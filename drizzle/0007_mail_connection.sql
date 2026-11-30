CREATE TABLE "mail_connection" (
	"id" smallint PRIMARY KEY DEFAULT 1 NOT NULL,
	"mailbox" text NOT NULL,
	"status" text NOT NULL,
	"refresh_token_enc" text,
	"access_token_enc" text,
	"access_expires_at" timestamp with time zone,
	"connected_at" timestamp with time zone,
	"connected_by" bigint,
	"last_ok_at" timestamp with time zone,
	"last_error_at" timestamp with time zone,
	"last_error_code" text,
	"version" integer DEFAULT 0 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mail_connection_id_check" CHECK ("mail_connection"."id" = 1),
	CONSTRAINT "mail_connection_status_check" CHECK ("mail_connection"."status" in ('connected','needs_reconnect','disconnected'))
);
