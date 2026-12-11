ALTER TABLE "oauth_token" ADD COLUMN "parent_id" uuid;--> statement-breakpoint
ALTER TABLE "oauth_token" ADD COLUMN "reissued_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "oauth_token" ADD CONSTRAINT "oauth_token_parent_id_oauth_token_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."oauth_token"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "oauth_token_parent_idx" ON "oauth_token" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "oauth_token_unspent_expires_idx" ON "oauth_token" USING btree ("expires_at") WHERE "oauth_token"."used_at" IS NULL;