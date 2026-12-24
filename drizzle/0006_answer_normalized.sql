ALTER TABLE "answer_translation" ADD COLUMN "normalized" text;--> statement-breakpoint
UPDATE "answer_translation" SET "normalized" = regexp_replace(btrim(regexp_replace(lower(normalize("question", NFKC) COLLATE "pg_c_utf8"), '\s+', ' ', 'g')), '[?!.:;\s]+$', '');--> statement-breakpoint
ALTER TABLE "answer_translation" ALTER COLUMN "normalized" SET NOT NULL;