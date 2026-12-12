-- Automatic IP updates. Additive only: one new table, nothing on pods changes. The inline foreign key takes a short
-- SHARE ROW EXCLUSIVE lock on pods while the (empty) table is created: reads go on, writes wait a moment. Tokens are kept
-- only as SHA-256 hex digests, one per pod, deleted with the pod. Safe to run again. Undo: DROP TABLE "pod_ddns_tokens";
CREATE TABLE IF NOT EXISTS "pod_ddns_tokens" (
	"pod_id" bigint PRIMARY KEY NOT NULL,
	"token_hash" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"last_ip_change_at" timestamp with time zone,
	CONSTRAINT "pod_ddns_tokens_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "pod_ddns_tokens_hash_check" CHECK ("pod_ddns_tokens"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "pod_ddns_tokens_pod_id_pods_id_fk" FOREIGN KEY ("pod_id") REFERENCES "public"."pods"("id") ON DELETE cascade ON UPDATE no action
);
