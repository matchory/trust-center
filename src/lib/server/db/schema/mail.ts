import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export const OUTBOUND_EMAIL_STATUSES = ['pending', 'sent', 'failed'] as const;
export type OutboundEmailStatus = (typeof OUTBOUND_EMAIL_STATUSES)[number];

/**
 * What `last_error` may say about a failed send: a reason from this closed set,
 * and the SMTP reply's numeric codes when there was a reply. Never the
 * server's sentence. A bounce names the recipient as a matter of course
 * (`550 5.1.1 <alice@example.com>: User unknown`), and neither erasure path
 * reads this column, so free text here is an address that outlives the purge
 * and the retention window (issue #11). `DELIVERY_ERROR_REASONS` draws the same
 * line for egress. `mailErrorReason` (mail/errors.ts) assigns them.
 */
export const MAIL_ERROR_REASONS = [
	// The server refused the address itself: an enhanced status of class X.1
	// (addressing), or a bare 550, 551 or 553 at RCPT TO.
	'recipient_rejected',
	// The server refused the credentials in SMTP_URL.
	'auth_failed',
	// Any other refusal from the server: relaying, policy, size, content.
	'rejected',
	// No conversation at all: refused, unresolvable, reset, or a TLS failure.
	'connection',
	'timeout',
	// The attachment's object was gone at send time, most often because a
	// purge removed it after the mail was queued.
	'attachment_missing',
	'other'
] as const;
export type MailErrorReason = (typeof MAIL_ERROR_REASONS)[number];

/**
 * Every value `last_error` may hold: a reason, optionally followed by the reply
 * code and its enhanced status, or the purge's own marker. It is also the
 * column's CHECK constraint, so no writer can store free text, and the
 * migration that added the constraint rewrote what was there before.
 */
export const MAIL_ERROR_PATTERN = new RegExp(
	`^((${MAIL_ERROR_REASONS.join('|')})( \\(\\d{3}( \\d\\.\\d{1,3}\\.\\d{1,3})?\\))?|requester purged)$`
);

/**
 * The queue and the record are the same row. `to` is requester personal data,
 * but this is a domain table rather than the audit log, so spec §10's `meta`
 * restriction does not apply — it is a column rather than buried in `payload`
 * precisely so purgeRequester can find and clear it.
 */
export const outboundEmail = pgTable(
	'outbound_email',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		to: text('to').notNull(),
		template: text('template').notNull(),
		locale: text('locale').notNull(),
		// Rendered at send time rather than at enqueue time, so a template fix
		// applies to mail that has not gone out yet.
		payload: jsonb('payload').notNull(),
		status: text('status').notNull().default('pending'),
		attempts: integer('attempts').notNull().default(0),
		nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
		lastError: text('last_error'),
		sentAt: timestamp('sent_at', { withTimezone: true }),
		providerId: text('provider_id'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		// The drain query's claim predicate. Partial, so the index stays small as
		// sent mail accumulates.
		index('outbound_email_claim_idx')
			.on(table.nextAttemptAt)
			.where(sql`${table.status} = 'pending'`),
		// The purge and the request sweep find a person's mail by address.
		index('outbound_email_to_idx').on(table.to),
		// The retention sweep's cutoff, so a tick reads only what it deletes.
		index('outbound_email_created_idx').on(table.createdAt),
		check('outbound_email_status_check', sql`${table.status} IN ('pending', 'sent', 'failed')`),
		// The pattern holds no quote, so it is safe to inline as a literal.
		check(
			'outbound_email_last_error_check',
			sql.raw(`"last_error" ~ '${MAIL_ERROR_PATTERN.source}'`)
		)
	]
);
