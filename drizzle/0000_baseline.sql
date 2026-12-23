CREATE TABLE "setting" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_event" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"seq" bigserial NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_type" text NOT NULL,
	"actor_id" text,
	"action" text NOT NULL,
	"subject_type" text,
	"subject_id" text,
	"ip" text,
	"ua" text,
	"request_id" text,
	"meta" jsonb,
	"actor_grant_id" uuid,
	"actor_client_host" text,
	"actor_credential_id" uuid,
	CONSTRAINT "audit_event_seq_unique" UNIQUE("seq"),
	CONSTRAINT "audit_event_actor_type_check" CHECK ("audit_event"."actor_type" IN ('staff', 'staff-unresolved', 'requester', 'subscriber', 'system', 'service', 'scim'))
);
--> statement-breakpoint
CREATE TABLE "audit_event_xid" (
	"xid" bigint NOT NULL,
	"seq" bigint NOT NULL,
	CONSTRAINT "audit_event_xid_xid_seq_pk" PRIMARY KEY("xid","seq")
);
--> statement-breakpoint
CREATE TABLE "audit_event_xid_generation" (
	"id" boolean PRIMARY KEY DEFAULT true NOT NULL,
	"generation" bigint NOT NULL,
	CONSTRAINT "audit_event_xid_generation_one_row" CHECK ("audit_event_xid_generation"."id")
);
--> statement-breakpoint
CREATE TABLE "staff_session" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_hash" text NOT NULL,
	"staff_user_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"ip" text,
	"ua" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "staff_session_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "staff_user" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"oidc_sub" text NOT NULL,
	"email" text NOT NULL,
	"idp_username" text,
	"name" text NOT NULL,
	"role" text NOT NULL,
	"last_login_at" timestamp with time zone,
	"disabled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "staff_user_oidc_sub_unique" UNIQUE("oidc_sub"),
	CONSTRAINT "staff_user_role_check" CHECK ("staff_user"."role" IN ('admin', 'approver', 'contributor'))
);
--> statement-breakpoint
CREATE TABLE "document" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"category_id" uuid NOT NULL,
	"tier" text DEFAULT 'public' NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"pin_position" integer,
	"home_changed_at" timestamp with time zone,
	"content_changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_slug_unique" UNIQUE("slug"),
	CONSTRAINT "document_tier_check" CHECK ("document"."tier" IN ('public', 'request', 'nda')),
	CONSTRAINT "document_status_check" CHECK ("document"."status" IN ('draft', 'published', 'archived')),
	CONSTRAINT "document_pin_position_check" CHECK ("document"."pin_position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "document_category" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_category_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "document_category_translation" (
	"category_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "document_category_translation_category_id_locale_pk" PRIMARY KEY("category_id","locale")
);
--> statement-breakpoint
CREATE TABLE "document_file" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"version" integer NOT NULL,
	"storage_key" text NOT NULL,
	"sha256" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"filename" text NOT NULL,
	"content_type" text NOT NULL,
	"page_count" integer,
	"valid_from" timestamp with time zone,
	"valid_until" timestamp with time zone,
	"is_current" boolean DEFAULT false NOT NULL,
	"uploaded_by_staff_id" uuid,
	"uploaded_by_service_principal_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "document_file_uploader_check" CHECK (num_nonnulls("document_file"."uploaded_by_staff_id", "document_file"."uploaded_by_service_principal_id") <= 1)
);
--> statement-breakpoint
CREATE TABLE "document_translation" (
	"document_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"title" text NOT NULL,
	"summary" text,
	CONSTRAINT "document_translation_document_id_locale_pk" PRIMARY KEY("document_id","locale")
);
--> statement-breakpoint
CREATE TABLE "access_group" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"nda_template_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "access_group_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "access_group_translation" (
	"group_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	CONSTRAINT "access_group_translation_group_id_locale_pk" PRIMARY KEY("group_id","locale")
);
--> statement-breakpoint
CREATE TABLE "document_group" (
	"document_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	CONSTRAINT "document_group_document_id_group_id_pk" PRIMARY KEY("document_id","group_id")
);
--> statement-breakpoint
CREATE TABLE "control" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"group_id" uuid NOT NULL,
	"status" text DEFAULT 'planned' NOT NULL,
	"published" boolean DEFAULT false NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "control_slug_unique" UNIQUE("slug"),
	CONSTRAINT "control_status_check" CHECK ("control"."status" IN ('implemented', 'in_progress', 'planned', 'not_applicable'))
);
--> statement-breakpoint
CREATE TABLE "control_evidence" (
	"control_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	CONSTRAINT "control_evidence_control_id_document_id_pk" PRIMARY KEY("control_id","document_id")
);
--> statement-breakpoint
CREATE TABLE "control_group" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "control_group_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "control_group_translation" (
	"group_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	CONSTRAINT "control_group_translation_group_id_locale_pk" PRIMARY KEY("group_id","locale")
);
--> statement-breakpoint
CREATE TABLE "control_translation" (
	"control_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"title" text NOT NULL,
	"description" text,
	CONSTRAINT "control_translation_control_id_locale_pk" PRIMARY KEY("control_id","locale")
);
--> statement-breakpoint
CREATE TABLE "certification" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"framework" text NOT NULL,
	"issuer" text,
	"valid_from" timestamp with time zone,
	"valid_until" timestamp with time zone,
	"certificate_document_id" uuid,
	"published" boolean DEFAULT false NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "certification_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "certification_translation" (
	"certification_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"scope" text NOT NULL,
	CONSTRAINT "certification_translation_certification_id_locale_pk" PRIMARY KEY("certification_id","locale")
);
--> statement-breakpoint
CREATE TABLE "posture_statement" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"status" text DEFAULT 'none' NOT NULL,
	"link_kind" text DEFAULT 'none' NOT NULL,
	"link_document_id" uuid,
	"link_section" text,
	"link_url" text,
	"published" boolean DEFAULT false NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"home_changed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "posture_statement_slug_unique" UNIQUE("slug"),
	CONSTRAINT "posture_statement_status_check" CHECK ("posture_statement"."status" IN ('none', 'current', 'on_request')),
	CONSTRAINT "posture_statement_link_kind_check" CHECK ("posture_statement"."link_kind" IN ('none', 'document', 'section', 'url')),
	CONSTRAINT "posture_statement_link_section_check" CHECK ("posture_statement"."link_section" IS NULL OR "posture_statement"."link_section" IN ('documents', 'controls', 'subprocessors', 'faq', 'updates')),
	CONSTRAINT "posture_statement_link_consistency_check" CHECK (("posture_statement"."link_section" IS NULL OR "posture_statement"."link_kind" = 'section')
				AND ("posture_statement"."link_url" IS NULL OR "posture_statement"."link_kind" = 'url')
				AND ("posture_statement"."link_document_id" IS NULL OR "posture_statement"."link_kind" = 'document')
				AND ("posture_statement"."link_kind" <> 'section' OR "posture_statement"."link_section" IS NOT NULL)
				AND ("posture_statement"."link_kind" <> 'url' OR "posture_statement"."link_url" IS NOT NULL)),
	CONSTRAINT "posture_statement_link_url_check" CHECK ("posture_statement"."link_url" IS NULL OR "posture_statement"."link_url" LIKE 'https://%')
);
--> statement-breakpoint
CREATE TABLE "posture_statement_translation" (
	"statement_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"label" text NOT NULL,
	"statement" text NOT NULL,
	CONSTRAINT "posture_statement_translation_statement_id_locale_pk" PRIMARY KEY("statement_id","locale")
);
--> statement-breakpoint
CREATE TABLE "subprocessor" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"legal_entity" text NOT NULL,
	"country" text NOT NULL,
	"region" text NOT NULL,
	"hosting_provider" text,
	"dpa_url" text,
	"started_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"published" boolean DEFAULT false NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"domain" text,
	"logo_storage_key" text,
	"logo_content_type" text,
	"logo_sha256" text,
	"logo_source" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subprocessor_slug_unique" UNIQUE("slug"),
	CONSTRAINT "subprocessor_logo_source_check" CHECK ("subprocessor"."logo_source" IN ('uploaded', 'fetched')),
	CONSTRAINT "subprocessor_logo_complete_check" CHECK (("subprocessor"."logo_storage_key" IS NULL) = ("subprocessor"."logo_content_type" IS NULL)
			AND ("subprocessor"."logo_storage_key" IS NULL) = ("subprocessor"."logo_sha256" IS NULL)
			AND ("subprocessor"."logo_storage_key" IS NULL) = ("subprocessor"."logo_source" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "subprocessor_translation" (
	"subprocessor_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"purpose" text NOT NULL,
	"data_categories" text NOT NULL,
	CONSTRAINT "subprocessor_translation_subprocessor_id_locale_pk" PRIMARY KEY("subprocessor_id","locale")
);
--> statement-breakpoint
CREATE TABLE "answer" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"category_id" uuid NOT NULL,
	"published" boolean DEFAULT false NOT NULL,
	"tier" text DEFAULT 'request' NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"owner_staff_id" uuid,
	"review_interval_days" integer,
	"reviewed_at" timestamp with time zone,
	"reviewed_by_staff_id" uuid,
	"auto_send_approved_at" timestamp with time zone,
	"auto_send_approved_by_staff_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"content_changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"text_changed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "answer_slug_unique" UNIQUE("slug"),
	CONSTRAINT "answer_tier_check" CHECK ("answer"."tier" IN ('public', 'request', 'nda')),
	CONSTRAINT "answer_review_interval_check" CHECK ("answer"."review_interval_days" BETWEEN 1 AND 1095)
);
--> statement-breakpoint
CREATE TABLE "answer_category" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "answer_category_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "answer_category_translation" (
	"category_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"name" text NOT NULL,
	CONSTRAINT "answer_category_translation_category_id_locale_pk" PRIMARY KEY("category_id","locale")
);
--> statement-breakpoint
CREATE TABLE "answer_framework_ref" (
	"framework" text NOT NULL,
	"ref" text NOT NULL,
	"answer_id" uuid NOT NULL,
	CONSTRAINT "answer_framework_ref_framework_ref_pk" PRIMARY KEY("framework","ref"),
	CONSTRAINT "answer_framework_ref_framework_check" CHECK ("answer_framework_ref"."framework" IN ('caiq-v4', 'hecvat'))
);
--> statement-breakpoint
CREATE TABLE "answer_gap" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"locale" text NOT NULL,
	"question" text NOT NULL,
	"normalized" text NOT NULL,
	"count" integer DEFAULT 1 NOT NULL,
	"first_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "answer_gap_unique" UNIQUE("locale","normalized")
);
--> statement-breakpoint
CREATE TABLE "answer_outcome" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"answer_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"question" text NOT NULL,
	"normalized" text NOT NULL,
	"outcome" text NOT NULL,
	"source" text NOT NULL,
	"staff_user_id" uuid,
	"service_principal_id" uuid,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "answer_outcome_outcome_check" CHECK ("answer_outcome"."outcome" IN ('accepted', 'edited', 'rejected_match', 'rejected_answer')),
	CONSTRAINT "answer_outcome_source_check" CHECK ("answer_outcome"."source" IN ('staff', 'agent', 'buyer_agent', 'service')),
	CONSTRAINT "answer_outcome_actor_check" CHECK (num_nonnulls("answer_outcome"."staff_user_id", "answer_outcome"."service_principal_id") <= 1)
);
--> statement-breakpoint
CREATE TABLE "answer_reference" (
	"answer_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"target_id" uuid NOT NULL,
	CONSTRAINT "answer_reference_answer_id_kind_target_id_pk" PRIMARY KEY("answer_id","kind","target_id"),
	CONSTRAINT "answer_reference_kind_check" CHECK ("answer_reference"."kind" IN ('control', 'document', 'certification'))
);
--> statement-breakpoint
CREATE TABLE "answer_translation" (
	"answer_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"question" text NOT NULL,
	"answer" text NOT NULL,
	CONSTRAINT "answer_translation_answer_id_locale_pk" PRIMARY KEY("answer_id","locale")
);
--> statement-breakpoint
CREATE TABLE "answer_variant" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"answer_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"question" text NOT NULL,
	"normalized" text NOT NULL,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "answer_variant_unique" UNIQUE("answer_id","locale","normalized"),
	CONSTRAINT "answer_variant_source_check" CHECK ("answer_variant"."source" IN ('staff', 'agent', 'import', 'service'))
);
--> statement-breakpoint
CREATE TABLE "update_post" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"kind" text NOT NULL,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "update_post_slug_unique" UNIQUE("slug"),
	CONSTRAINT "update_post_kind_check" CHECK ("update_post"."kind" IN ('document', 'subprocessor', 'certification', 'advisory'))
);
--> statement-breakpoint
CREATE TABLE "update_post_translation" (
	"post_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	CONSTRAINT "update_post_translation_post_id_locale_pk" PRIMARY KEY("post_id","locale")
);
--> statement-breakpoint
CREATE TABLE "magic_link" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_hash" text NOT NULL,
	"requester_id" uuid,
	"request_id" uuid,
	"purpose" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"consumed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "magic_link_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "magic_link_purpose_check" CHECK ("magic_link"."purpose" IN ('verify_request', 'sign_in')),
	CONSTRAINT "magic_link_requester_check" CHECK (("magic_link"."purpose" = 'sign_in') = ("magic_link"."requester_id" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "requester" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"name" text NOT NULL,
	"company" text NOT NULL,
	"company_domain" text NOT NULL,
	"locale" text NOT NULL,
	"notes" text,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"purged_at" timestamp with time zone,
	CONSTRAINT "requester_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "requester_session" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_hash" text NOT NULL,
	"requester_id" uuid NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"ip" text,
	"ua" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "requester_session_token_hash_unique" UNIQUE("token_hash")
);
--> statement-breakpoint
CREATE TABLE "access_grant" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"requester_id" uuid NOT NULL,
	"request_id" uuid,
	"term_days" integer NOT NULL,
	"granted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"revoked_by_staff_id" uuid,
	"expiry_reminder_sent_at" timestamp with time zone,
	"acceptance_due_at" timestamp with time zone,
	"acceptance_reminder_sent_at" timestamp with time zone,
	"closed_at" timestamp with time zone,
	CONSTRAINT "access_grant_term_days_check" CHECK ("access_grant"."term_days" >= 1),
	CONSTRAINT "access_grant_inert_check" CHECK ("access_grant"."expires_at" IS NOT NULL OR "access_grant"."acceptance_due_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "access_grant_document" (
	"grant_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	CONSTRAINT "access_grant_document_grant_id_document_id_pk" PRIMARY KEY("grant_id","document_id")
);
--> statement-breakpoint
CREATE TABLE "access_grant_group" (
	"grant_id" uuid NOT NULL,
	"group_id" uuid NOT NULL,
	CONSTRAINT "access_grant_group_grant_id_group_id_pk" PRIMARY KEY("grant_id","group_id")
);
--> statement-breakpoint
CREATE TABLE "access_grant_tier" (
	"grant_id" uuid NOT NULL,
	"tier" text NOT NULL,
	CONSTRAINT "access_grant_tier_grant_id_tier_pk" PRIMARY KEY("grant_id","tier"),
	CONSTRAINT "access_grant_tier_check" CHECK (tier IN ('request', 'nda'))
);
--> statement-breakpoint
CREATE TABLE "access_request" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"requester_id" uuid,
	"status" text DEFAULT 'unverified' NOT NULL,
	"justification" text,
	"source" text DEFAULT 'portal' NOT NULL,
	"submitted_email" text,
	"submitted_name" text,
	"submitted_company" text,
	"decided_by_staff_id" uuid,
	"decided_at" timestamp with time zone,
	"reason" text,
	"question_asked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "access_request_status_check" CHECK ("access_request"."status" IN ('unverified', 'pending', 'info_requested', 'approved', 'denied')),
	CONSTRAINT "access_request_source_check" CHECK ("access_request"."source" IN ('portal', 'invite')),
	CONSTRAINT "access_request_verification_check" CHECK (CASE WHEN "access_request"."status" = 'unverified'
			         THEN "access_request"."requester_id" IS NULL AND "access_request"."submitted_email" IS NOT NULL
			         ELSE "access_request"."requester_id" IS NOT NULL AND "access_request"."submitted_email" IS NULL
			    END)
);
--> statement-breakpoint
CREATE TABLE "access_request_document" (
	"request_id" uuid NOT NULL,
	"document_id" uuid NOT NULL,
	CONSTRAINT "access_request_document_request_id_document_id_pk" PRIMARY KEY("request_id","document_id")
);
--> statement-breakpoint
CREATE TABLE "access_request_tier" (
	"request_id" uuid NOT NULL,
	"tier" text NOT NULL,
	CONSTRAINT "access_request_tier_request_id_tier_pk" PRIMARY KEY("request_id","tier"),
	CONSTRAINT "access_request_tier_check" CHECK (tier IN ('request', 'nda'))
);
--> statement-breakpoint
CREATE TABLE "access_rule" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pattern" text NOT NULL,
	"action" text NOT NULL,
	"priority" integer DEFAULT 100 NOT NULL,
	"required_label_id" uuid,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "access_rule_action_check" CHECK ("access_rule"."action" IN ('auto_approve', 'review', 'deny'))
);
--> statement-breakpoint
CREATE TABLE "access_rule_tier" (
	"rule_id" uuid NOT NULL,
	"tier" text NOT NULL,
	CONSTRAINT "access_rule_tier_rule_id_tier_pk" PRIMARY KEY("rule_id","tier"),
	CONSTRAINT "access_rule_tier_check" CHECK (tier IN ('request', 'nda'))
);
--> statement-breakpoint
CREATE TABLE "domain_label" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"pattern" text NOT NULL,
	"label_id" uuid NOT NULL,
	"asserted_by" uuid NOT NULL,
	"asserted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "domain_label_pattern_label_unique" UNIQUE("pattern","label_id"),
	CONSTRAINT "domain_label_pattern_normal" CHECK ("domain_label"."pattern" = lower(btrim("domain_label"."pattern")))
);
--> statement-breakpoint
CREATE TABLE "label" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "label_key_unique" UNIQUE("key")
);
--> statement-breakpoint
CREATE TABLE "service_principal_label" (
	"principal_id" uuid NOT NULL,
	"label_id" uuid NOT NULL,
	CONSTRAINT "service_principal_label_principal_id_label_id_pk" PRIMARY KEY("principal_id","label_id")
);
--> statement-breakpoint
CREATE TABLE "rate_limit" (
	"key" text PRIMARY KEY NOT NULL,
	"window_start" timestamp with time zone NOT NULL,
	"count" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "outbound_email" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"to" text NOT NULL,
	"template" text NOT NULL,
	"locale" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"sent_at" timestamp with time zone,
	"provider_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "outbound_email_status_check" CHECK ("outbound_email"."status" IN ('pending', 'sent', 'failed')),
	CONSTRAINT "outbound_email_last_error_check" CHECK ("last_error" ~ '^((recipient_rejected|auth_failed|rejected|connection|timeout|attachment_missing|other)( \(\d{3}( \d\.\d{1,3}\.\d{1,3})?\))?|requester purged)$')
);
--> statement-breakpoint
CREATE TABLE "access_grant_acceptance" (
	"grant_id" uuid NOT NULL,
	"acceptance_id" uuid NOT NULL,
	CONSTRAINT "access_grant_acceptance_grant_id_acceptance_id_pk" PRIMARY KEY("grant_id","acceptance_id")
);
--> statement-breakpoint
CREATE TABLE "access_grant_nda" (
	"grant_id" uuid NOT NULL,
	"nda_template_id" uuid NOT NULL,
	"disposition" text NOT NULL,
	"decided_by_staff_id" uuid,
	"reason" text,
	CONSTRAINT "access_grant_nda_grant_id_nda_template_id_pk" PRIMARY KEY("grant_id","nda_template_id"),
	CONSTRAINT "access_grant_nda_disposition_check" CHECK ("access_grant_nda"."disposition" IN ('required', 'waived'))
);
--> statement-breakpoint
CREATE TABLE "nda_acceptance" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"requester_id" uuid NOT NULL,
	"version_id" uuid NOT NULL,
	"method" text DEFAULT 'clickthrough' NOT NULL,
	"accepted_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ip" text,
	"ua" text,
	"typed_name" text NOT NULL,
	"email" text NOT NULL,
	"company" text NOT NULL,
	"company_domain" text NOT NULL,
	"template_sha256" text NOT NULL,
	"record_pdf_key" text,
	CONSTRAINT "nda_acceptance_person_version_key" UNIQUE("requester_id","version_id"),
	CONSTRAINT "nda_acceptance_method_check" CHECK ("nda_acceptance"."method" IN ('clickthrough'))
);
--> statement-breakpoint
CREATE TABLE "nda_template" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "nda_template_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
CREATE TABLE "nda_template_body" (
	"version_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"body_md" text NOT NULL,
	"sha256" text NOT NULL,
	CONSTRAINT "nda_template_body_version_id_locale_pk" PRIMARY KEY("version_id","locale")
);
--> statement-breakpoint
CREATE TABLE "nda_template_translation" (
	"template_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	CONSTRAINT "nda_template_translation_template_id_locale_pk" PRIMARY KEY("template_id","locale")
);
--> statement-breakpoint
CREATE TABLE "nda_template_version" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"template_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"effective_from" timestamp with time zone,
	"first_accepted_at" timestamp with time zone,
	"retired_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "nda_template_version_template_id_version_unique" UNIQUE("template_id","version"),
	CONSTRAINT "nda_template_version_number_check" CHECK ("nda_template_version"."version" >= 1)
);
--> statement-breakpoint
CREATE TABLE "subscription" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"email" text NOT NULL,
	"locale" text NOT NULL,
	"confirm_token_hash" text,
	"confirm_expires_at" timestamp with time zone,
	"confirmed_at" timestamp with time zone,
	"last_notified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "subscription_email_unique" UNIQUE("email"),
	CONSTRAINT "subscription_confirm_token_hash_unique" UNIQUE("confirm_token_hash"),
	CONSTRAINT "subscription_confirm_token_check" CHECK (("subscription"."confirmed_at" IS NULL) = ("subscription"."confirm_token_hash" IS NOT NULL)),
	CONSTRAINT "subscription_confirm_expires_check" CHECK (("subscription"."confirmed_at" IS NULL) = ("subscription"."confirm_expires_at" IS NOT NULL)),
	CONSTRAINT "subscription_cursor_check" CHECK (("subscription"."confirmed_at" IS NULL) = ("subscription"."last_notified_at" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "subscription_manage_token" (
	"token_hash" text PRIMARY KEY NOT NULL,
	"subscription_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "subscription_topic" (
	"subscription_id" uuid NOT NULL,
	"topic" text NOT NULL,
	CONSTRAINT "subscription_topic_subscription_id_topic_pk" PRIMARY KEY("subscription_id","topic"),
	CONSTRAINT "subscription_topic_check" CHECK ("subscription_topic"."topic" IN ('document', 'subprocessor', 'certification', 'advisory'))
);
--> statement-breakpoint
CREATE TABLE "update_post_subprocessor" (
	"post_id" uuid NOT NULL,
	"subprocessor_id" uuid NOT NULL,
	"direction" text NOT NULL,
	CONSTRAINT "update_post_subprocessor_post_id_subprocessor_id_pk" PRIMARY KEY("post_id","subprocessor_id"),
	CONSTRAINT "update_post_subprocessor_direction_check" CHECK ("update_post_subprocessor"."direction" IN ('added', 'removed'))
);
--> statement-breakpoint
CREATE TABLE "event_delivery" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"endpoint_id" uuid NOT NULL,
	"audit_seq" bigint NOT NULL,
	"audit_id" uuid NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_status_code" integer,
	"last_error" text,
	"delivered_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_delivery_endpoint_seq_key" UNIQUE("endpoint_id","audit_seq"),
	CONSTRAINT "event_delivery_status_check" CHECK ("event_delivery"."status" IN ('pending', 'delivered', 'failed', 'skipped'))
);
--> statement-breakpoint
CREATE TABLE "event_endpoint" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"url" text NOT NULL,
	"format" text NOT NULL,
	"secret_version" integer DEFAULT 1 NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"cursor_xmin" bigint NOT NULL,
	"cursor_seq" bigint DEFAULT 0 NOT NULL,
	"last_success_at" timestamp with time zone,
	"disabled_at" timestamp with time zone,
	"disabled_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "event_endpoint_format_check" CHECK ("event_endpoint"."format" IN ('generic', 'teams')),
	CONSTRAINT "event_endpoint_disabled_check" CHECK (("event_endpoint"."enabled" = false) = ("event_endpoint"."disabled_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "event_endpoint_filter" (
	"endpoint_id" uuid NOT NULL,
	"pattern" text NOT NULL,
	CONSTRAINT "event_endpoint_filter_endpoint_id_pattern_pk" PRIMARY KEY("endpoint_id","pattern")
);
--> statement-breakpoint
CREATE TABLE "audit_batch" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cursor_xmin" bigint NOT NULL,
	"cursor_seq" bigint NOT NULL,
	"prev_cursor_xmin" bigint NOT NULL,
	"prev_cursor_seq" bigint NOT NULL,
	"row_count" integer NOT NULL,
	"min_seq" bigint NOT NULL,
	"max_seq" bigint NOT NULL,
	"byte_count" integer NOT NULL,
	"digest" text NOT NULL,
	CONSTRAINT "audit_batch_cursor_key" UNIQUE("cursor_xmin","cursor_seq")
);
--> statement-breakpoint
CREATE TABLE "audit_batch_shipment" (
	"batch_id" uuid NOT NULL,
	"sink" text NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_error" text,
	"last_status_code" integer,
	"shipped_at" timestamp with time zone,
	"object_key" text,
	"digest" text,
	CONSTRAINT "audit_batch_shipment_batch_id_sink_pk" PRIMARY KEY("batch_id","sink"),
	CONSTRAINT "audit_batch_shipment_sink_check" CHECK ("audit_batch_shipment"."sink" IN ('s3', 'syslog'))
);
--> statement-breakpoint
CREATE TABLE "scim_secret" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"secret_hash" text NOT NULL,
	"created_by_staff_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"revoked_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	CONSTRAINT "scim_secret_secret_hash_unique" UNIQUE("secret_hash")
);
--> statement-breakpoint
CREATE TABLE "scim_user" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_name" text NOT NULL,
	"external_id" text,
	"display_name" text,
	"active" boolean DEFAULT true NOT NULL,
	"staff_user_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_assertion_jti" (
	"issuer" text NOT NULL,
	"jti" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "oauth_assertion_jti_issuer_jti_pk" PRIMARY KEY("issuer","jti")
);
--> statement-breakpoint
CREATE TABLE "oauth_client" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"client_id_url" text NOT NULL,
	"host" text NOT NULL,
	"metadata" jsonb NOT NULL,
	"fetched_at" timestamp with time zone NOT NULL,
	"cache_until" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "oauth_client_client_id_url_unique" UNIQUE("client_id_url")
);
--> statement-breakpoint
CREATE TABLE "oauth_grant" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"staff_user_id" uuid NOT NULL,
	"client_id" uuid NOT NULL,
	"client_host" text NOT NULL,
	"resource" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_used_at" timestamp with time zone,
	"revoked_at" timestamp with time zone,
	"consented_role" text NOT NULL,
	"issuer" text,
	"reallowed_at" timestamp with time zone,
	"revoked_by_staff_id" uuid,
	"revoked_reason" text,
	"subject" text,
	CONSTRAINT "oauth_grant_consented_role_check" CHECK ("oauth_grant"."consented_role" IN ('admin', 'approver', 'contributor'))
);
--> statement-breakpoint
CREATE TABLE "oauth_token" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"grant_id" uuid NOT NULL,
	"parent_id" uuid,
	"kind" text NOT NULL,
	"token_hash" text NOT NULL,
	"code_challenge" text,
	"redirect_uri" text,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"reissued_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "oauth_token_token_hash_unique" UNIQUE("token_hash"),
	CONSTRAINT "oauth_token_kind_check" CHECK ("oauth_token"."kind" IN ('code', 'access', 'refresh'))
);
--> statement-breakpoint
CREATE TABLE "pending_action" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"grant_id" uuid NOT NULL,
	"operation" text NOT NULL,
	"input" jsonb NOT NULL,
	"description" text NOT NULL,
	"descriptions" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"decided_at" timestamp with time zone,
	"outcome" text,
	"confirmed_via" text,
	CONSTRAINT "pending_action_outcome_check" CHECK ("pending_action"."outcome" IN ('confirmed', 'rejected', 'expired', 'failed')),
	CONSTRAINT "pending_action_confirmed_via_check" CHECK ("pending_action"."confirmed_via" IN ('elicitation', 'console'))
);
--> statement-breakpoint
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
	CONSTRAINT "service_principal_scopes_check" CHECK ("service_principal"."scopes" <@ ARRAY['content:read', 'content:write', 'content:publish', 'activity:read', 'facts:write']::text[])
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
	CONSTRAINT "service_principal_credential_kind_check" CHECK ("service_principal_credential"."kind" IN ('secret', 'key', 'bearer')),
	CONSTRAINT "service_principal_credential_alg_check" CHECK ("service_principal_credential"."alg" IN ('RS256', 'ES256', 'EdDSA')),
	CONSTRAINT "service_principal_credential_shape_check" CHECK (("service_principal_credential"."kind" IN ('secret', 'bearer') AND "service_principal_credential"."secret_hash" IS NOT NULL AND "service_principal_credential"."public_jwk" IS NULL AND "service_principal_credential"."alg" IS NULL) OR ("service_principal_credential"."kind" = 'key' AND "service_principal_credential"."secret_hash" IS NULL AND "service_principal_credential"."public_jwk" IS NOT NULL AND "service_principal_credential"."alg" IS NOT NULL))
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
ALTER TABLE "audit_event_xid" ADD CONSTRAINT "audit_event_xid_seq_audit_event_seq_fk" FOREIGN KEY ("seq") REFERENCES "public"."audit_event"("seq") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_session" ADD CONSTRAINT "staff_session_staff_user_id_staff_user_id_fk" FOREIGN KEY ("staff_user_id") REFERENCES "public"."staff_user"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document" ADD CONSTRAINT "document_category_id_document_category_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."document_category"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_category_translation" ADD CONSTRAINT "document_category_translation_category_id_document_category_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."document_category"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_file" ADD CONSTRAINT "document_file_document_id_document_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."document"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_file" ADD CONSTRAINT "document_file_uploaded_by_staff_id_staff_user_id_fk" FOREIGN KEY ("uploaded_by_staff_id") REFERENCES "public"."staff_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_file" ADD CONSTRAINT "document_file_uploaded_by_service_principal_id_service_principal_id_fk" FOREIGN KEY ("uploaded_by_service_principal_id") REFERENCES "public"."service_principal"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_translation" ADD CONSTRAINT "document_translation_document_id_document_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."document"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_group" ADD CONSTRAINT "access_group_nda_template_id_nda_template_id_fk" FOREIGN KEY ("nda_template_id") REFERENCES "public"."nda_template"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_group_translation" ADD CONSTRAINT "access_group_translation_group_id_access_group_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."access_group"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_group" ADD CONSTRAINT "document_group_document_id_document_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."document"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_group" ADD CONSTRAINT "document_group_group_id_access_group_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."access_group"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "control" ADD CONSTRAINT "control_group_id_control_group_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."control_group"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "control_evidence" ADD CONSTRAINT "control_evidence_control_id_control_id_fk" FOREIGN KEY ("control_id") REFERENCES "public"."control"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "control_evidence" ADD CONSTRAINT "control_evidence_document_id_document_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."document"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "control_group_translation" ADD CONSTRAINT "control_group_translation_group_id_control_group_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."control_group"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "control_translation" ADD CONSTRAINT "control_translation_control_id_control_id_fk" FOREIGN KEY ("control_id") REFERENCES "public"."control"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certification" ADD CONSTRAINT "certification_certificate_document_id_document_id_fk" FOREIGN KEY ("certificate_document_id") REFERENCES "public"."document"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "certification_translation" ADD CONSTRAINT "certification_translation_certification_id_certification_id_fk" FOREIGN KEY ("certification_id") REFERENCES "public"."certification"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posture_statement" ADD CONSTRAINT "posture_statement_link_document_id_document_id_fk" FOREIGN KEY ("link_document_id") REFERENCES "public"."document"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "posture_statement_translation" ADD CONSTRAINT "posture_statement_translation_statement_id_posture_statement_id_fk" FOREIGN KEY ("statement_id") REFERENCES "public"."posture_statement"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subprocessor_translation" ADD CONSTRAINT "subprocessor_translation_subprocessor_id_subprocessor_id_fk" FOREIGN KEY ("subprocessor_id") REFERENCES "public"."subprocessor"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer" ADD CONSTRAINT "answer_category_id_answer_category_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."answer_category"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer" ADD CONSTRAINT "answer_owner_staff_id_staff_user_id_fk" FOREIGN KEY ("owner_staff_id") REFERENCES "public"."staff_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer" ADD CONSTRAINT "answer_reviewed_by_staff_id_staff_user_id_fk" FOREIGN KEY ("reviewed_by_staff_id") REFERENCES "public"."staff_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer" ADD CONSTRAINT "answer_auto_send_approved_by_staff_id_staff_user_id_fk" FOREIGN KEY ("auto_send_approved_by_staff_id") REFERENCES "public"."staff_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer_category_translation" ADD CONSTRAINT "answer_category_translation_category_id_answer_category_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."answer_category"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer_framework_ref" ADD CONSTRAINT "answer_framework_ref_answer_id_answer_id_fk" FOREIGN KEY ("answer_id") REFERENCES "public"."answer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer_outcome" ADD CONSTRAINT "answer_outcome_answer_id_answer_id_fk" FOREIGN KEY ("answer_id") REFERENCES "public"."answer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer_outcome" ADD CONSTRAINT "answer_outcome_staff_user_id_staff_user_id_fk" FOREIGN KEY ("staff_user_id") REFERENCES "public"."staff_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer_outcome" ADD CONSTRAINT "answer_outcome_service_principal_id_service_principal_id_fk" FOREIGN KEY ("service_principal_id") REFERENCES "public"."service_principal"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer_reference" ADD CONSTRAINT "answer_reference_answer_id_answer_id_fk" FOREIGN KEY ("answer_id") REFERENCES "public"."answer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer_translation" ADD CONSTRAINT "answer_translation_answer_id_answer_id_fk" FOREIGN KEY ("answer_id") REFERENCES "public"."answer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer_variant" ADD CONSTRAINT "answer_variant_answer_id_answer_id_fk" FOREIGN KEY ("answer_id") REFERENCES "public"."answer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "update_post_translation" ADD CONSTRAINT "update_post_translation_post_id_update_post_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."update_post"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "magic_link" ADD CONSTRAINT "magic_link_requester_id_requester_id_fk" FOREIGN KEY ("requester_id") REFERENCES "public"."requester"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "magic_link" ADD CONSTRAINT "magic_link_request_id_access_request_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."access_request"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "requester_session" ADD CONSTRAINT "requester_session_requester_id_requester_id_fk" FOREIGN KEY ("requester_id") REFERENCES "public"."requester"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grant" ADD CONSTRAINT "access_grant_requester_id_requester_id_fk" FOREIGN KEY ("requester_id") REFERENCES "public"."requester"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grant" ADD CONSTRAINT "access_grant_request_id_access_request_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."access_request"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grant" ADD CONSTRAINT "access_grant_revoked_by_staff_id_staff_user_id_fk" FOREIGN KEY ("revoked_by_staff_id") REFERENCES "public"."staff_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grant_document" ADD CONSTRAINT "access_grant_document_grant_id_access_grant_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."access_grant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grant_document" ADD CONSTRAINT "access_grant_document_document_id_document_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."document"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grant_group" ADD CONSTRAINT "access_grant_group_grant_id_access_grant_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."access_grant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grant_group" ADD CONSTRAINT "access_grant_group_group_id_access_group_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."access_group"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grant_tier" ADD CONSTRAINT "access_grant_tier_grant_id_access_grant_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."access_grant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_request" ADD CONSTRAINT "access_request_requester_id_requester_id_fk" FOREIGN KEY ("requester_id") REFERENCES "public"."requester"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_request" ADD CONSTRAINT "access_request_decided_by_staff_id_staff_user_id_fk" FOREIGN KEY ("decided_by_staff_id") REFERENCES "public"."staff_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_request_document" ADD CONSTRAINT "access_request_document_request_id_access_request_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."access_request"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_request_document" ADD CONSTRAINT "access_request_document_document_id_document_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."document"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_request_tier" ADD CONSTRAINT "access_request_tier_request_id_access_request_id_fk" FOREIGN KEY ("request_id") REFERENCES "public"."access_request"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_rule" ADD CONSTRAINT "access_rule_required_label_id_label_id_fk" FOREIGN KEY ("required_label_id") REFERENCES "public"."label"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_rule_tier" ADD CONSTRAINT "access_rule_tier_rule_id_access_rule_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."access_rule"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "domain_label" ADD CONSTRAINT "domain_label_label_id_label_id_fk" FOREIGN KEY ("label_id") REFERENCES "public"."label"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "domain_label" ADD CONSTRAINT "domain_label_asserted_by_service_principal_id_fk" FOREIGN KEY ("asserted_by") REFERENCES "public"."service_principal"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_principal_label" ADD CONSTRAINT "service_principal_label_principal_id_service_principal_id_fk" FOREIGN KEY ("principal_id") REFERENCES "public"."service_principal"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_principal_label" ADD CONSTRAINT "service_principal_label_label_id_label_id_fk" FOREIGN KEY ("label_id") REFERENCES "public"."label"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grant_acceptance" ADD CONSTRAINT "access_grant_acceptance_grant_id_access_grant_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."access_grant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grant_acceptance" ADD CONSTRAINT "access_grant_acceptance_acceptance_id_nda_acceptance_id_fk" FOREIGN KEY ("acceptance_id") REFERENCES "public"."nda_acceptance"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grant_nda" ADD CONSTRAINT "access_grant_nda_grant_id_access_grant_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."access_grant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grant_nda" ADD CONSTRAINT "access_grant_nda_nda_template_id_nda_template_id_fk" FOREIGN KEY ("nda_template_id") REFERENCES "public"."nda_template"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "access_grant_nda" ADD CONSTRAINT "access_grant_nda_decided_by_staff_id_staff_user_id_fk" FOREIGN KEY ("decided_by_staff_id") REFERENCES "public"."staff_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nda_acceptance" ADD CONSTRAINT "nda_acceptance_requester_id_requester_id_fk" FOREIGN KEY ("requester_id") REFERENCES "public"."requester"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nda_acceptance" ADD CONSTRAINT "nda_acceptance_version_id_nda_template_version_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."nda_template_version"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nda_template_body" ADD CONSTRAINT "nda_template_body_version_id_nda_template_version_id_fk" FOREIGN KEY ("version_id") REFERENCES "public"."nda_template_version"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nda_template_translation" ADD CONSTRAINT "nda_template_translation_template_id_nda_template_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."nda_template"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "nda_template_version" ADD CONSTRAINT "nda_template_version_template_id_nda_template_id_fk" FOREIGN KEY ("template_id") REFERENCES "public"."nda_template"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_manage_token" ADD CONSTRAINT "subscription_manage_token_subscription_id_subscription_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscription"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "subscription_topic" ADD CONSTRAINT "subscription_topic_subscription_id_subscription_id_fk" FOREIGN KEY ("subscription_id") REFERENCES "public"."subscription"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "update_post_subprocessor" ADD CONSTRAINT "update_post_subprocessor_post_id_update_post_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."update_post"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "update_post_subprocessor" ADD CONSTRAINT "update_post_subprocessor_subprocessor_id_subprocessor_id_fk" FOREIGN KEY ("subprocessor_id") REFERENCES "public"."subprocessor"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_delivery" ADD CONSTRAINT "event_delivery_endpoint_id_event_endpoint_id_fk" FOREIGN KEY ("endpoint_id") REFERENCES "public"."event_endpoint"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "event_endpoint_filter" ADD CONSTRAINT "event_endpoint_filter_endpoint_id_event_endpoint_id_fk" FOREIGN KEY ("endpoint_id") REFERENCES "public"."event_endpoint"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "audit_batch_shipment" ADD CONSTRAINT "audit_batch_shipment_batch_id_audit_batch_id_fk" FOREIGN KEY ("batch_id") REFERENCES "public"."audit_batch"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scim_secret" ADD CONSTRAINT "scim_secret_created_by_staff_id_staff_user_id_fk" FOREIGN KEY ("created_by_staff_id") REFERENCES "public"."staff_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scim_user" ADD CONSTRAINT "scim_user_staff_user_id_staff_user_id_fk" FOREIGN KEY ("staff_user_id") REFERENCES "public"."staff_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_grant" ADD CONSTRAINT "oauth_grant_staff_user_id_staff_user_id_fk" FOREIGN KEY ("staff_user_id") REFERENCES "public"."staff_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_grant" ADD CONSTRAINT "oauth_grant_client_id_oauth_client_id_fk" FOREIGN KEY ("client_id") REFERENCES "public"."oauth_client"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_grant" ADD CONSTRAINT "oauth_grant_revoked_by_staff_id_staff_user_id_fk" FOREIGN KEY ("revoked_by_staff_id") REFERENCES "public"."staff_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_token" ADD CONSTRAINT "oauth_token_grant_id_oauth_grant_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."oauth_grant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "oauth_token" ADD CONSTRAINT "oauth_token_parent_id_oauth_token_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."oauth_token"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_action" ADD CONSTRAINT "pending_action_grant_id_oauth_grant_id_fk" FOREIGN KEY ("grant_id") REFERENCES "public"."oauth_grant"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_principal" ADD CONSTRAINT "service_principal_created_by_staff_id_staff_user_id_fk" FOREIGN KEY ("created_by_staff_id") REFERENCES "public"."staff_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_principal_credential" ADD CONSTRAINT "service_principal_credential_principal_id_service_principal_id_fk" FOREIGN KEY ("principal_id") REFERENCES "public"."service_principal"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_principal_credential" ADD CONSTRAINT "service_principal_credential_created_by_staff_id_staff_user_id_fk" FOREIGN KEY ("created_by_staff_id") REFERENCES "public"."staff_user"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_principal_read" ADD CONSTRAINT "service_principal_read_principal_id_service_principal_id_fk" FOREIGN KEY ("principal_id") REFERENCES "public"."service_principal"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_principal_token" ADD CONSTRAINT "service_principal_token_credential_id_service_principal_credential_id_fk" FOREIGN KEY ("credential_id") REFERENCES "public"."service_principal_credential"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "service_principal_token" ADD CONSTRAINT "service_principal_token_principal_id_service_principal_id_fk" FOREIGN KEY ("principal_id") REFERENCES "public"."service_principal"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_event_subject_idx" ON "audit_event" USING btree ("subject_type","subject_id");--> statement-breakpoint
CREATE INDEX "audit_event_at_idx" ON "audit_event" USING btree ("at");--> statement-breakpoint
CREATE INDEX "audit_event_actor_idx" ON "audit_event" USING btree ("actor_type","actor_id");--> statement-breakpoint
CREATE INDEX "audit_event_action_idx" ON "audit_event" USING btree ("action","seq");--> statement-breakpoint
CREATE INDEX "audit_event_published_idx" ON "audit_event" USING btree ("seq" DESC NULLS FIRST) WHERE "audit_event"."action" LIKE '%.published';--> statement-breakpoint
CREATE INDEX "staff_session_user_idx" ON "staff_session" USING btree ("staff_user_id");--> statement-breakpoint
CREATE INDEX "staff_session_expires_idx" ON "staff_session" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "staff_user_idp_username_idx" ON "staff_user" USING btree (lower("idp_username"));--> statement-breakpoint
CREATE INDEX "document_category_idx" ON "document" USING btree ("category_id");--> statement-breakpoint
CREATE UNIQUE INDEX "document_file_version_idx" ON "document_file" USING btree ("document_id","locale","version");--> statement-breakpoint
CREATE UNIQUE INDEX "document_file_current_idx" ON "document_file" USING btree ("document_id","locale") WHERE "document_file"."is_current";--> statement-breakpoint
CREATE INDEX "document_group_group_idx" ON "document_group" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX "control_group_idx" ON "control" USING btree ("group_id");--> statement-breakpoint
CREATE INDEX "answer_category_idx" ON "answer" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX "answer_outcome_answer_idx" ON "answer_outcome" USING btree ("answer_id");--> statement-breakpoint
CREATE INDEX "answer_outcome_question_idx" ON "answer_outcome" USING btree ("locale","normalized");--> statement-breakpoint
CREATE INDEX "update_post_published_idx" ON "update_post" USING btree ("published_at");--> statement-breakpoint
CREATE INDEX "magic_link_expires_idx" ON "magic_link" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "magic_link_request_idx" ON "magic_link" USING btree ("request_id");--> statement-breakpoint
CREATE INDEX "magic_link_requester_idx" ON "magic_link" USING btree ("requester_id");--> statement-breakpoint
CREATE INDEX "requester_session_requester_idx" ON "requester_session" USING btree ("requester_id");--> statement-breakpoint
CREATE INDEX "requester_session_expires_idx" ON "requester_session" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "access_grant_requester_idx" ON "access_grant" USING btree ("requester_id");--> statement-breakpoint
CREATE INDEX "access_grant_request_idx" ON "access_grant" USING btree ("request_id");--> statement-breakpoint
CREATE INDEX "access_grant_expires_idx" ON "access_grant" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "access_request_status_idx" ON "access_request" USING btree ("status","created_at");--> statement-breakpoint
CREATE INDEX "access_request_requester_idx" ON "access_request" USING btree ("requester_id");--> statement-breakpoint
CREATE INDEX "access_request_created_idx" ON "access_request" USING btree ("created_at" DESC NULLS FIRST) WHERE "access_request"."status" <> 'unverified';--> statement-breakpoint
CREATE INDEX "access_rule_priority_idx" ON "access_rule" USING btree ("priority");--> statement-breakpoint
CREATE INDEX "rate_limit_window_idx" ON "rate_limit" USING btree ("window_start");--> statement-breakpoint
CREATE INDEX "outbound_email_claim_idx" ON "outbound_email" USING btree ("next_attempt_at") WHERE "outbound_email"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "outbound_email_to_idx" ON "outbound_email" USING btree ("to");--> statement-breakpoint
CREATE INDEX "outbound_email_created_idx" ON "outbound_email" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "nda_acceptance_domain_idx" ON "nda_acceptance" USING btree ("company_domain");--> statement-breakpoint
CREATE INDEX "nda_template_version_template_idx" ON "nda_template_version" USING btree ("template_id","effective_from");--> statement-breakpoint
CREATE INDEX "subscription_confirm_expires_idx" ON "subscription" USING btree ("confirm_expires_at") WHERE "subscription"."confirmed_at" IS NULL;--> statement-breakpoint
CREATE INDEX "subscription_last_notified_idx" ON "subscription" USING btree ("last_notified_at") WHERE "subscription"."confirmed_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "subscription_manage_token_subscription_idx" ON "subscription_manage_token" USING btree ("subscription_id");--> statement-breakpoint
CREATE INDEX "event_delivery_claim_idx" ON "event_delivery" USING btree ("next_attempt_at") WHERE "event_delivery"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "event_delivery_endpoint_idx" ON "event_delivery" USING btree ("endpoint_id","status") WHERE "event_delivery"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "event_delivery_outcome_idx" ON "event_delivery" USING btree ("endpoint_id","created_at" DESC NULLS FIRST,"id" DESC NULLS FIRST);--> statement-breakpoint
CREATE INDEX "audit_batch_created_idx" ON "audit_batch" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "audit_batch_shipment_claim_idx" ON "audit_batch_shipment" USING btree ("sink","next_attempt_at") WHERE "audit_batch_shipment"."shipped_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "scim_user_user_name_idx" ON "scim_user" USING btree (lower("user_name"));--> statement-breakpoint
CREATE UNIQUE INDEX "scim_user_staff_user_idx" ON "scim_user" USING btree ("staff_user_id");--> statement-breakpoint
CREATE INDEX "oauth_assertion_jti_expires_idx" ON "oauth_assertion_jti" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "oauth_grant_staff_user_idx" ON "oauth_grant" USING btree ("staff_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "oauth_grant_live_issuer_uq" ON "oauth_grant" USING btree ("staff_user_id","client_id","resource","issuer") WHERE "oauth_grant"."issuer" IS NOT NULL AND "oauth_grant"."revoked_at" IS NULL;--> statement-breakpoint
CREATE INDEX "oauth_token_grant_idx" ON "oauth_token" USING btree ("grant_id");--> statement-breakpoint
CREATE INDEX "oauth_token_parent_idx" ON "oauth_token" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "oauth_token_unspent_expires_idx" ON "oauth_token" USING btree ("expires_at") WHERE "oauth_token"."used_at" IS NULL;--> statement-breakpoint
CREATE INDEX "pending_action_grant_idx" ON "pending_action" USING btree ("grant_id");--> statement-breakpoint
CREATE INDEX "service_principal_credential_principal_idx" ON "service_principal_credential" USING btree ("principal_id");--> statement-breakpoint
CREATE INDEX "service_principal_token_expires_idx" ON "service_principal_token" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "service_principal_token_credential_idx" ON "service_principal_token" USING btree ("credential_id");
--> statement-breakpoint
CREATE FUNCTION audit_batch_forbid_change() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
	RAISE EXCEPTION 'audit_batch is append-only';
END;
$$;
--> statement-breakpoint
CREATE FUNCTION audit_batch_forbid_truncate() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
	RAISE EXCEPTION 'audit_batch is append-only: the table cannot be truncated';
END;
$$;
--> statement-breakpoint
CREATE FUNCTION audit_batch_require_monotonic() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
DECLARE
	max_xmin bigint;
	max_seq bigint;
BEGIN
	SELECT b."cursor_xmin", b."cursor_seq" INTO max_xmin, max_seq
	FROM "audit_batch" b
	ORDER BY b."cursor_xmin" DESC, b."cursor_seq" DESC
	LIMIT 1;

	IF max_xmin IS NULL THEN
		max_xmin := 0;
		max_seq := 0;
	END IF;

	IF (NEW."prev_cursor_xmin", NEW."prev_cursor_seq") IS DISTINCT FROM (max_xmin, max_seq) THEN
		RAISE EXCEPTION 'audit_batch cursor chain broken: prev (%,%) does not match current head (%,%)',
			NEW."prev_cursor_xmin", NEW."prev_cursor_seq", max_xmin, max_seq;
	END IF;

	IF (NEW."cursor_xmin", NEW."cursor_seq") <= (max_xmin, max_seq) THEN
		RAISE EXCEPTION 'audit_batch cursor must advance: (%,%) is not above (%,%)',
			NEW."cursor_xmin", NEW."cursor_seq", max_xmin, max_seq;
	END IF;

	RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION audit_batch_shipment_forbid_rewrite() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
	IF TG_OP = 'DELETE' THEN
		RAISE EXCEPTION 'audit_batch_shipment is append-only';
	END IF;

	IF NEW."batch_id" IS DISTINCT FROM OLD."batch_id"
		OR NEW."sink" IS DISTINCT FROM OLD."sink"
	THEN
		RAISE EXCEPTION 'audit_batch_shipment identity may not change';
	END IF;

	RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION audit_batch_shipment_forbid_truncate() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
	RAISE EXCEPTION 'audit_batch_shipment is append-only: the table cannot be truncated';
END;
$$;
--> statement-breakpoint
CREATE FUNCTION audit_event_forbid_delete() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
	RAISE EXCEPTION 'audit_event is append-only: rows cannot be deleted';
END;
$$;
--> statement-breakpoint
CREATE FUNCTION audit_event_forbid_rewrite() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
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
--> statement-breakpoint
CREATE FUNCTION audit_event_forbid_truncate() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
	RAISE EXCEPTION 'audit_event is append-only: the table cannot be truncated';
END;
$$;
--> statement-breakpoint
CREATE FUNCTION audit_event_record_xid() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
	INSERT INTO "public"."audit_event_xid" ("xid", "seq")
	SELECT pg_current_xact_id()::text::bigint, "seq" FROM inserted;
	RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION audit_event_xid_forbid_write() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
BEGIN
	IF TG_OP = 'INSERT' THEN
		IF pg_trigger_depth() > 1 THEN
			RETURN NEW;
		END IF;
		RAISE EXCEPTION 'audit_event_xid is written only by the insert trigger on audit_event';
	END IF;

	RAISE EXCEPTION 'audit_event_xid is append-only: rows cannot be changed or removed';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER audit_batch_forbid_change BEFORE DELETE OR UPDATE ON audit_batch FOR EACH ROW EXECUTE FUNCTION audit_batch_forbid_change();
--> statement-breakpoint
CREATE TRIGGER audit_batch_forbid_truncate BEFORE TRUNCATE ON audit_batch FOR EACH STATEMENT EXECUTE FUNCTION audit_batch_forbid_truncate();
--> statement-breakpoint
CREATE TRIGGER audit_batch_require_monotonic BEFORE INSERT ON audit_batch FOR EACH ROW EXECUTE FUNCTION audit_batch_require_monotonic();
--> statement-breakpoint
CREATE TRIGGER audit_batch_shipment_forbid_rewrite BEFORE DELETE OR UPDATE ON audit_batch_shipment FOR EACH ROW EXECUTE FUNCTION audit_batch_shipment_forbid_rewrite();
--> statement-breakpoint
CREATE TRIGGER audit_batch_shipment_forbid_truncate BEFORE TRUNCATE ON audit_batch_shipment FOR EACH STATEMENT EXECUTE FUNCTION audit_batch_shipment_forbid_truncate();
--> statement-breakpoint
CREATE TRIGGER audit_event_forbid_delete BEFORE DELETE ON audit_event FOR EACH ROW EXECUTE FUNCTION audit_event_forbid_delete();
--> statement-breakpoint
CREATE TRIGGER audit_event_forbid_rewrite BEFORE UPDATE ON audit_event FOR EACH ROW EXECUTE FUNCTION audit_event_forbid_rewrite();
--> statement-breakpoint
CREATE TRIGGER audit_event_forbid_truncate BEFORE TRUNCATE ON audit_event FOR EACH STATEMENT EXECUTE FUNCTION audit_event_forbid_truncate();
--> statement-breakpoint
CREATE TRIGGER audit_event_record_xid AFTER INSERT ON audit_event REFERENCING NEW TABLE AS inserted FOR EACH STATEMENT EXECUTE FUNCTION audit_event_record_xid();
--> statement-breakpoint
CREATE TRIGGER audit_event_xid_forbid_truncate BEFORE TRUNCATE ON audit_event_xid FOR EACH STATEMENT EXECUTE FUNCTION audit_event_xid_forbid_write();
--> statement-breakpoint
CREATE TRIGGER audit_event_xid_forbid_write BEFORE INSERT OR DELETE OR UPDATE ON audit_event_xid FOR EACH ROW EXECUTE FUNCTION audit_event_xid_forbid_write();
