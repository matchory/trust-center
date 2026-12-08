-- outbound_email.last_error held the SMTP server's own message, and a bounce
-- names its recipient ("550 5.1.1 <alice@example.com>: User unknown"). Neither
-- the purge nor the retention sweep reads this column, so those addresses
-- outlived both (issue #11). From here on it holds a reason from
-- MAIL_ERROR_REASONS plus the reply's numeric codes (src/lib/server/db/schema/mail.ts).
--
-- The rows written before this migration are rewritten first: they are the
-- ones carrying addresses today, and the constraint below would refuse them.
-- Their reason cannot be recovered from the text without keeping the text, so
-- they become 'other'.
UPDATE "outbound_email"
SET "last_error" = 'other'
WHERE "last_error" IS NOT NULL
	AND "last_error" !~ '^((recipient_rejected|auth_failed|rejected|connection|timeout|attachment_missing|other)( \(\d{3}( \d\.\d{1,3}\.\d{1,3})?\))?|requester purged)$';
--> statement-breakpoint
ALTER TABLE "outbound_email" ADD CONSTRAINT "outbound_email_last_error_check" CHECK ("last_error" ~ '^((recipient_rejected|auth_failed|rejected|connection|timeout|attachment_missing|other)( \(\d{3}( \d\.\d{1,3}\.\d{1,3})?\))?|requester purged)$');
