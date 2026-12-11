CREATE TABLE "oauth_assertion_jti" (
	"issuer" text NOT NULL,
	"jti" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "oauth_assertion_jti_issuer_jti_pk" PRIMARY KEY("issuer","jti")
);
--> statement-breakpoint
ALTER TABLE "oauth_grant" ADD COLUMN "issuer" text;--> statement-breakpoint
ALTER TABLE "oauth_grant" ADD COLUMN "reallowed_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "oauth_assertion_jti_expires_idx" ON "oauth_assertion_jti" USING btree ("expires_at");--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_grant_live_issuer_uq" ON "oauth_grant" USING btree ("staff_user_id","client_id","resource","issuer") WHERE "oauth_grant"."issuer" IS NOT NULL AND "oauth_grant"."revoked_at" IS NULL;