CREATE TABLE "service_principal_label" (
	"principal_id" uuid NOT NULL,
	"label_id" uuid NOT NULL,
	CONSTRAINT "service_principal_label_principal_id_label_id_pk" PRIMARY KEY("principal_id","label_id")
);
--> statement-breakpoint
CREATE TABLE "service_principal_read" (
	"principal_id" uuid NOT NULL,
	"day" date NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	"first_seq" bigint,
	"last_seq" bigint,
	CONSTRAINT "service_principal_read_principal_id_day_pk" PRIMARY KEY("principal_id","day")
);
--> statement-breakpoint
ALTER TABLE "service_principal" DROP CONSTRAINT "service_principal_scopes_check";--> statement-breakpoint
ALTER TABLE "service_principal_credential" DROP CONSTRAINT "service_principal_credential_kind_check";--> statement-breakpoint
ALTER TABLE "service_principal_credential" DROP CONSTRAINT "service_principal_credential_shape_check";--> statement-breakpoint
ALTER TABLE "domain_label" DROP CONSTRAINT "domain_label_asserted_by_api_token_id_fk";
--> statement-breakpoint
ALTER TABLE "service_principal" ADD CONSTRAINT "service_principal_scopes_check" CHECK ("service_principal"."scopes" <@ ARRAY['content:read', 'content:write', 'content:publish', 'activity:read', 'facts:write']::text[]);--> statement-breakpoint
ALTER TABLE "service_principal_credential" ADD CONSTRAINT "service_principal_credential_kind_check" CHECK ("service_principal_credential"."kind" IN ('secret', 'key', 'bearer'));--> statement-breakpoint
ALTER TABLE "service_principal_credential" ADD CONSTRAINT "service_principal_credential_shape_check" CHECK (("service_principal_credential"."kind" IN ('secret', 'bearer') AND "service_principal_credential"."secret_hash" IS NOT NULL AND "service_principal_credential"."public_jwk" IS NULL AND "service_principal_credential"."alg" IS NULL) OR ("service_principal_credential"."kind" = 'key' AND "service_principal_credential"."secret_hash" IS NULL AND "service_principal_credential"."public_jwk" IS NOT NULL AND "service_principal_credential"."alg" IS NOT NULL));--> statement-breakpoint
-- Hand-written (#163): every API token becomes an API client that keeps its id,
-- so a fact still names who asserted it and an audit event whose actor is the
-- token still resolves to its name. `scim:write` is no scope: SCIM has a secret
-- of its own since 0053. A token that was revoked, expired or held nothing else
-- becomes a disabled client.
INSERT INTO "service_principal" ("id", "client_id", "name", "description", "scopes", "created_by_staff_id", "created_at", "updated_at", "disabled_at", "last_used_at")
SELECT t."id",
	'tcp_' || replace(gen_random_uuid()::text, '-', ''),
	t."name",
	'',
	array_remove(t."capabilities", 'scim:write'),
	t."created_by",
	t."created_at",
	now(),
	CASE
		WHEN t."revoked_at" IS NOT NULL THEN t."revoked_at"
		WHEN t."expires_at" <= now() THEN t."expires_at"
		WHEN t."capabilities" = ARRAY['scim:write']::text[] THEN now()
	END,
	t."last_used_at"
FROM "api_token" t;--> statement-breakpoint
-- The old credential, as a record of its dates and never as a way in: revoked,
-- and holding a marker where a digest would be, so no presented secret matches.
INSERT INTO "service_principal_credential" ("principal_id", "kind", "secret_hash", "created_by_staff_id", "created_at", "expires_at", "revoked_at", "last_used_at")
SELECT t."id", 'bearer', 'api_token:' || t."id", t."created_by", t."created_at", t."expires_at", coalesce(t."revoked_at", now()), t."last_used_at"
FROM "api_token" t;--> statement-breakpoint
INSERT INTO "service_principal_label" ("principal_id", "label_id")
SELECT "token_id", "label_id" FROM "api_token_label";--> statement-breakpoint
INSERT INTO "service_principal_read" ("principal_id", "day", "count", "first_seq", "last_seq")
SELECT "token_id", "day", "count", "first_seq", "last_seq" FROM "api_token_read";--> statement-breakpoint
ALTER TABLE "service_principal_label" ADD CONSTRAINT "service_principal_label_principal_id_service_principal_id_fk" FOREIGN KEY ("principal_id") REFERENCES "public"."service_principal"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_principal_label" ADD CONSTRAINT "service_principal_label_label_id_label_id_fk" FOREIGN KEY ("label_id") REFERENCES "public"."label"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_principal_read" ADD CONSTRAINT "service_principal_read_principal_id_service_principal_id_fk" FOREIGN KEY ("principal_id") REFERENCES "public"."service_principal"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "domain_label" ADD CONSTRAINT "domain_label_asserted_by_service_principal_id_fk" FOREIGN KEY ("asserted_by") REFERENCES "public"."service_principal"("id") ON DELETE no action ON UPDATE no action;