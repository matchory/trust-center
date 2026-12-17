CREATE TABLE "service_principal" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id" text NOT NULL,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"scopes" text[] NOT NULL,
	"created_by_staff_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"disabled_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	CONSTRAINT "service_principal_client_id_unique" UNIQUE("client_id"),
	CONSTRAINT "service_principal_scopes_check" CHECK ("service_principal"."scopes" <@ ARRAY['content:read', 'content:write', 'content:publish']::text[])
);
--> statement-breakpoint
CREATE TABLE "service_principal_credential" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"principal_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"secret_hash" text,
	"public_jwk" jsonb,
	"alg" text,
	"created_by_staff_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	CONSTRAINT "service_principal_credential_secret_hash_unique" UNIQUE("secret_hash"),
	CONSTRAINT "service_principal_credential_kind_check" CHECK ("service_principal_credential"."kind" IN ('secret', 'key')),
	CONSTRAINT "service_principal_credential_alg_check" CHECK ("service_principal_credential"."alg" IN ('RS256', 'ES256', 'EdDSA')),
	CONSTRAINT "service_principal_credential_shape_check" CHECK (("service_principal_credential"."kind" = 'secret' AND "service_principal_credential"."secret_hash" IS NOT NULL AND "service_principal_credential"."public_jwk" IS NULL AND "service_principal_credential"."alg" IS NULL) OR ("service_principal_credential"."kind" = 'key' AND "service_principal_credential"."secret_hash" IS NULL AND "service_principal_credential"."public_jwk" IS NOT NULL AND "service_principal_credential"."alg" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "service_principal_token" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"credential_id" uuid NOT NULL,
	"principal_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"scopes" text[] NOT NULL,
	"resource" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "service_principal_token_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
ALTER TABLE "audit_event" DROP CONSTRAINT "audit_event_actor_type_check";--> statement-breakpoint
ALTER TABLE "answer_outcome" DROP CONSTRAINT "answer_outcome_source_check";--> statement-breakpoint
ALTER TABLE "answer_variant" DROP CONSTRAINT "answer_variant_source_check";--> statement-breakpoint
ALTER TABLE "audit_event" ADD COLUMN "actor_credential_id" uuid;--> statement-breakpoint
ALTER TABLE "document_file" ADD COLUMN "uploaded_by_service_principal_id" uuid;--> statement-breakpoint
ALTER TABLE "answer_outcome" ADD COLUMN "service_principal_id" uuid;--> statement-breakpoint
ALTER TABLE "service_principal" ADD CONSTRAINT "service_principal_created_by_staff_id_staff_user_id_fk" FOREIGN KEY ("created_by_staff_id") REFERENCES "public"."staff_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_principal_credential" ADD CONSTRAINT "service_principal_credential_principal_id_service_principal_id_fk" FOREIGN KEY ("principal_id") REFERENCES "public"."service_principal"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_principal_credential" ADD CONSTRAINT "service_principal_credential_created_by_staff_id_staff_user_id_fk" FOREIGN KEY ("created_by_staff_id") REFERENCES "public"."staff_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_principal_token" ADD CONSTRAINT "service_principal_token_credential_id_service_principal_credential_id_fk" FOREIGN KEY ("credential_id") REFERENCES "public"."service_principal_credential"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_principal_token" ADD CONSTRAINT "service_principal_token_principal_id_service_principal_id_fk" FOREIGN KEY ("principal_id") REFERENCES "public"."service_principal"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "service_principal_credential_principal_idx" ON "service_principal_credential" USING btree ("principal_id");--> statement-breakpoint
CREATE INDEX "service_principal_token_expires_idx" ON "service_principal_token" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "service_principal_token_credential_idx" ON "service_principal_token" USING btree ("credential_id");--> statement-breakpoint
ALTER TABLE "document_file" ADD CONSTRAINT "document_file_uploaded_by_service_principal_id_service_principal_id_fk" FOREIGN KEY ("uploaded_by_service_principal_id") REFERENCES "public"."service_principal"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer_outcome" ADD CONSTRAINT "answer_outcome_service_principal_id_service_principal_id_fk" FOREIGN KEY ("service_principal_id") REFERENCES "public"."service_principal"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_event" ADD CONSTRAINT "audit_event_actor_type_check" CHECK ("audit_event"."actor_type" IN ('staff', 'staff-unresolved', 'requester', 'subscriber', 'system', 'api-token', 'service'));--> statement-breakpoint
ALTER TABLE "document_file" ADD CONSTRAINT "document_file_uploader_check" CHECK (num_nonnulls("document_file"."uploaded_by_staff_id", "document_file"."uploaded_by_service_principal_id") <= 1);--> statement-breakpoint
ALTER TABLE "answer_outcome" ADD CONSTRAINT "answer_outcome_actor_check" CHECK (num_nonnulls("answer_outcome"."staff_user_id", "answer_outcome"."service_principal_id") <= 1);--> statement-breakpoint
ALTER TABLE "answer_outcome" ADD CONSTRAINT "answer_outcome_source_check" CHECK ("answer_outcome"."source" IN ('staff', 'agent', 'buyer_agent', 'service'));--> statement-breakpoint
ALTER TABLE "answer_variant" ADD CONSTRAINT "answer_variant_source_check" CHECK ("answer_variant"."source" IN ('staff', 'agent', 'import', 'service'));--> statement-breakpoint

-- `actor_credential_id` is the sibling of `actor_grant_id` and is held equal by
-- the append-only trigger the same way (drizzle/0040): the trigger names its
-- columns, so a column added later is silently rewritable until it is named
-- here. Only the two lines below differ from 0040's function.
CREATE OR REPLACE FUNCTION "audit_event_forbid_rewrite"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	IF NEW."id" IS DISTINCT FROM OLD."id"
		OR NEW."seq" IS DISTINCT FROM OLD."seq"
		OR NEW."at" IS DISTINCT FROM OLD."at"
		OR NEW."actor_type" IS DISTINCT FROM OLD."actor_type"
		OR NEW."action" IS DISTINCT FROM OLD."action"
		OR NEW."subject_type" IS DISTINCT FROM OLD."subject_type"
		OR NEW."subject_id" IS DISTINCT FROM OLD."subject_id"
		OR NEW."request_id" IS DISTINCT FROM OLD."request_id"
		OR NEW."meta" IS DISTINCT FROM OLD."meta"
		OR NEW."actor_grant_id" IS DISTINCT FROM OLD."actor_grant_id"
		OR NEW."actor_client_host" IS DISTINCT FROM OLD."actor_client_host"
		OR NEW."actor_credential_id" IS DISTINCT FROM OLD."actor_credential_id"
	THEN
		RAISE EXCEPTION 'audit_event is append-only: only ip, ua and actor_id may change';
	END IF;

	IF (NEW."ip" IS NOT NULL AND NEW."ip" IS DISTINCT FROM OLD."ip")
		OR (NEW."ua" IS NOT NULL AND NEW."ua" IS DISTINCT FROM OLD."ua")
		OR (NEW."actor_id" IS NOT NULL AND NEW."actor_id" IS DISTINCT FROM OLD."actor_id")
	THEN
		RAISE EXCEPTION 'audit_event pseudonymization may only clear ip, ua and actor_id, never rewrite them';
	END IF;

	RETURN NEW;
END;
$$;
