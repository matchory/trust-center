ALTER TABLE "oauth_grant" ADD COLUMN "revoked_by_staff_id" uuid;--> statement-breakpoint
ALTER TABLE "oauth_grant" ADD COLUMN "revoked_reason" text;--> statement-breakpoint
ALTER TABLE "oauth_grant" ADD COLUMN "subject" text;--> statement-breakpoint
ALTER TABLE "oauth_grant" ADD CONSTRAINT "oauth_grant_revoked_by_staff_id_staff_user_id_fk" FOREIGN KEY ("revoked_by_staff_id") REFERENCES "public"."staff_user"("id") ON DELETE no action ON UPDATE no action;