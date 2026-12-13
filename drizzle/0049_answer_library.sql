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
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "answer_outcome_outcome_check" CHECK ("answer_outcome"."outcome" IN ('accepted', 'edited', 'rejected_match', 'rejected_answer')),
	CONSTRAINT "answer_outcome_source_check" CHECK ("answer_outcome"."source" IN ('staff', 'agent', 'buyer_agent'))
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
CREATE TABLE "answer_variant" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"answer_id" uuid NOT NULL,
	"locale" text NOT NULL,
	"question" text NOT NULL,
	"normalized" text NOT NULL,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "answer_variant_unique" UNIQUE("answer_id","locale","normalized"),
	CONSTRAINT "answer_variant_source_check" CHECK ("answer_variant"."source" IN ('staff', 'agent', 'import'))
);
--> statement-breakpoint
ALTER TABLE "answer" DROP CONSTRAINT "answer_visibility_check";--> statement-breakpoint
ALTER TABLE "answer" ADD COLUMN "category_id" uuid;--> statement-breakpoint
ALTER TABLE "answer" ADD COLUMN "published" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "answer" ADD COLUMN "tier" text DEFAULT 'request' NOT NULL;--> statement-breakpoint
ALTER TABLE "answer" ADD COLUMN "owner_staff_id" uuid;--> statement-breakpoint
ALTER TABLE "answer" ADD COLUMN "review_interval_days" integer;--> statement-breakpoint
ALTER TABLE "answer" ADD COLUMN "reviewed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "answer" ADD COLUMN "reviewed_by_staff_id" uuid;--> statement-breakpoint
ALTER TABLE "answer" ADD COLUMN "auto_send_approved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "answer" ADD COLUMN "auto_send_approved_by_staff_id" uuid;--> statement-breakpoint
-- Hand-written: migrate the answers instead of dropping what they said.
--
-- Each distinct category string becomes one category, named with that string
-- in both 'de' and 'en'. A migration reads no environment, so it cannot know
-- which locales an operator enabled; the compiled locales are exactly these
-- two, so every reader keeps the heading they see today, and staff translate
-- from there. Positions follow the order the portal grouped by before (the
-- category string under the database's collation). The slug is what slugFrom
-- (src/lib/server/slug.ts) would make of the name, with the -2, -3 suffix
-- freeSlug adds on a collision; collisions are settled in byte order so the
-- outcome does not depend on the collation. A name with nothing an address
-- can hold gets 'category'.
DO $$
DECLARE
	r record;
	base text;
	candidate text;
	n integer;
	created uuid;
BEGIN
	FOR r IN
		SELECT category, (row_number() OVER (ORDER BY category))::integer - 1 AS position
		FROM (SELECT DISTINCT category FROM answer) AS d
		ORDER BY category COLLATE "C"
	LOOP
		base := coalesce(
			nullif(
				trim(BOTH '-' FROM regexp_replace(
					lower(replace(regexp_replace(normalize(r.category, NFKD), '[\u0300-\u036f]', '', 'g'), 'ß', 'ss')),
					'[^a-z0-9]+', '-', 'g'
				)),
				''
			),
			'category'
		);
		candidate := base;
		n := 1;
		WHILE EXISTS (SELECT 1 FROM answer_category WHERE slug = candidate) LOOP
			n := n + 1;
			candidate := base || '-' || n;
		END LOOP;
		INSERT INTO answer_category (slug, position) VALUES (candidate, r.position)
			RETURNING id INTO created;
		INSERT INTO answer_category_translation (category_id, locale, name)
			VALUES (created, 'de', r.category), (created, 'en', r.category);
		UPDATE answer SET category_id = created WHERE category = r.category;
	END LOOP;
END $$;--> statement-breakpoint
-- Nothing becomes more visible: a public answer stays published on the public
-- tier; an internal one is unpublished (staff-only) on the default tier, which
-- the column default already gave it.
UPDATE "answer" SET "published" = true, "tier" = 'public' WHERE "visibility" = 'public';--> statement-breakpoint
ALTER TABLE "answer" ALTER COLUMN "category_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "answer_category_translation" ADD CONSTRAINT "answer_category_translation_category_id_answer_category_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."answer_category"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer_framework_ref" ADD CONSTRAINT "answer_framework_ref_answer_id_answer_id_fk" FOREIGN KEY ("answer_id") REFERENCES "public"."answer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer_outcome" ADD CONSTRAINT "answer_outcome_answer_id_answer_id_fk" FOREIGN KEY ("answer_id") REFERENCES "public"."answer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer_outcome" ADD CONSTRAINT "answer_outcome_staff_user_id_staff_user_id_fk" FOREIGN KEY ("staff_user_id") REFERENCES "public"."staff_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer_reference" ADD CONSTRAINT "answer_reference_answer_id_answer_id_fk" FOREIGN KEY ("answer_id") REFERENCES "public"."answer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer_variant" ADD CONSTRAINT "answer_variant_answer_id_answer_id_fk" FOREIGN KEY ("answer_id") REFERENCES "public"."answer"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "answer_outcome_answer_idx" ON "answer_outcome" USING btree ("answer_id");--> statement-breakpoint
CREATE INDEX "answer_outcome_question_idx" ON "answer_outcome" USING btree ("locale","normalized");--> statement-breakpoint
ALTER TABLE "answer" ADD CONSTRAINT "answer_category_id_answer_category_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."answer_category"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer" ADD CONSTRAINT "answer_owner_staff_id_staff_user_id_fk" FOREIGN KEY ("owner_staff_id") REFERENCES "public"."staff_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer" ADD CONSTRAINT "answer_reviewed_by_staff_id_staff_user_id_fk" FOREIGN KEY ("reviewed_by_staff_id") REFERENCES "public"."staff_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "answer" ADD CONSTRAINT "answer_auto_send_approved_by_staff_id_staff_user_id_fk" FOREIGN KEY ("auto_send_approved_by_staff_id") REFERENCES "public"."staff_user"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "answer_category_idx" ON "answer" USING btree ("category_id");--> statement-breakpoint
ALTER TABLE "answer" DROP COLUMN "category";--> statement-breakpoint
ALTER TABLE "answer" DROP COLUMN "visibility";--> statement-breakpoint
ALTER TABLE "answer" ADD CONSTRAINT "answer_tier_check" CHECK ("answer"."tier" IN ('public', 'request', 'nda'));--> statement-breakpoint
ALTER TABLE "answer" ADD CONSTRAINT "answer_review_interval_check" CHECK ("answer"."review_interval_days" BETWEEN 1 AND 1095);--> statement-breakpoint
ALTER TABLE "answer" ADD COLUMN "content_changed_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "answer" ADD COLUMN "text_changed_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
-- Hand-written: an answer written before these columns existed last changed, as
-- far as anything recorded says, when its row did. now() would date every
-- existing answer, and its text, to the upgrade: the portal's "Last updated"
-- would move for a change nobody made.
UPDATE "answer" SET "content_changed_at" = "updated_at", "text_changed_at" = "updated_at";
