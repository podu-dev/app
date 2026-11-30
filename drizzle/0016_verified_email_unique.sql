-- One Podu account per verified email. Fails if two users already share a linkable verified email
-- (plain ASCII with one @, ASCII case folded): merge or delete one first. Other emails never link, so they are left out.
CREATE UNIQUE INDEX "users_verified_email_uniq" ON "users" USING btree (translate("email", 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz')) WHERE "users"."email_verified" and "users"."email" ~ '^[!-?A-~]*@[!-?A-~]*$';--> statement-breakpoint
-- The 30-day rule reads the oldest linked sign-in account. Bring every user's date to it once; only ever older, never newer.
UPDATE "users" SET "gh_created_at" = m."oldest" FROM (SELECT "user_id", min("account_created_at") AS "oldest" FROM "provider_accounts" GROUP BY "user_id") m WHERE "users"."id" = m."user_id" AND m."oldest" < "users"."gh_created_at";
