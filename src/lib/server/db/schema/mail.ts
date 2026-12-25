import { sql } from 'drizzle-orm';
import { check, index, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export const OUTBOUND_EMAIL_STATUSES = ['pending', 'sent', 'failed'] as const;
export type OutboundEmailStatus = (typeof OUTBOUND_EMAIL_STATUSES)[number];

/** Never the server's reply: a bounce names the recipient, and no erasure reads this column. */
export const MAIL_ERROR_REASONS = [
	'recipient_rejected',
	'auth_failed',
	'rejected',
	'connection',
	'timeout',
	'attachment_missing',
	'other'
] as const;
export type MailErrorReason = (typeof MAIL_ERROR_REASONS)[number];

/** Also the column's CHECK constraint, so no writer can store free text. */
export const MAIL_ERROR_PATTERN = new RegExp(
	`^((${MAIL_ERROR_REASONS.join('|')})( \\(\\d{3}( \\d\\.\\d{1,3}\\.\\d{1,3})?\\))?|requester purged)$`
);

/** `to` is a column, not part of `payload`, so an erasure can find and clear it. */
export const outboundEmail = pgTable(
	'outbound_email',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		to: text('to').notNull(),
		template: text('template').notNull(),
		locale: text('locale').notNull(),
		// Rendered at send time, so a template fix reaches queued mail.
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
		index('outbound_email_claim_idx')
			.on(table.nextAttemptAt)
			.where(sql`${table.status} = 'pending'`),
		index('outbound_email_failed_idx')
			.on(table.nextAttemptAt)
			.where(sql`${table.status} = 'failed'`),
		// The purge and the request sweep find a person's mail by address.
		index('outbound_email_to_idx').on(table.to),
		// The retention sweep's cutoff, so a tick reads only what it deletes.
		index('outbound_email_created_idx').on(table.createdAt),
		check('outbound_email_status_check', sql`${table.status} IN ('pending', 'sent', 'failed')`),
		// The pattern holds no quote, so it is safe to inline.
		check(
			'outbound_email_last_error_check',
			sql.raw(`"last_error" ~ '${MAIL_ERROR_PATTERN.source}'`)
		)
	]
);
