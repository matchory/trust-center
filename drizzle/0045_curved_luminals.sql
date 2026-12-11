-- Hand-extended: a grant made before this column existed has no record of the role its consent page showed. It is backfilled with the lower role, so no existing connection gains anything; one that acted as admin acts as approver until its person connects it again.
ALTER TABLE "oauth_grant" ADD COLUMN "consented_role" text;--> statement-breakpoint
UPDATE "oauth_grant" SET "consented_role" = 'approver';--> statement-breakpoint
ALTER TABLE "oauth_grant" ALTER COLUMN "consented_role" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "oauth_grant" ADD CONSTRAINT "oauth_grant_consented_role_check" CHECK ("oauth_grant"."consented_role" IN ('admin', 'approver'));
