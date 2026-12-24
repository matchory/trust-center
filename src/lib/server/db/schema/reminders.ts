import { sql } from 'drizzle-orm';
import { check, integer, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';

/** The end date is part of the key, so a renewed item is reminded of again. */
export const expiryReminder = pgTable(
	'expiry_reminder',
	{
		subjectType: text('subject_type').notNull(),
		subjectId: uuid('subject_id').notNull(),
		validUntil: timestamp('valid_until', { withTimezone: true }).notNull(),
		// 0 once it has expired.
		daysBefore: integer('days_before').notNull(),
		at: timestamp('at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		primaryKey({
			name: 'expiry_reminder_pk',
			columns: [table.subjectType, table.subjectId, table.validUntil, table.daysBefore]
		}),
		check(
			'expiry_reminder_subject_type_check',
			sql`${table.subjectType} IN ('certification', 'document_file')`
		)
	]
);
