ALTER TABLE "staff_user" DROP CONSTRAINT "staff_user_role_check";--> statement-breakpoint
ALTER TABLE "oauth_grant" DROP CONSTRAINT "oauth_grant_consented_role_check";--> statement-breakpoint
ALTER TABLE "staff_user" ADD CONSTRAINT "staff_user_role_check" CHECK ("staff_user"."role" IN ('admin', 'approver', 'contributor'));--> statement-breakpoint
ALTER TABLE "oauth_grant" ADD CONSTRAINT "oauth_grant_consented_role_check" CHECK ("oauth_grant"."consented_role" IN ('admin', 'approver', 'contributor'));