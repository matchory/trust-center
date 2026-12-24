import { sql } from 'drizzle-orm';
import {
	boolean,
	check,
	integer,
	pgTable,
	primaryKey,
	text,
	timestamp,
	uuid
} from 'drizzle-orm/pg-core';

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

/** The due date is part of the key, so the next review is reminded of again. */
export const reviewReminder = pgTable(
	'review_reminder',
	{
		subjectType: text('subject_type').notNull(),
		subjectId: uuid('subject_id').notNull(),
		dueAt: timestamp('due_at', { withTimezone: true }).notNull(),
		overdue: boolean('overdue').notNull(),
		at: timestamp('at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		primaryKey({
			name: 'review_reminder_pk',
			columns: [table.subjectType, table.subjectId, table.dueAt, table.overdue]
		}),
		check(
			'review_reminder_subject_type_check',
			sql`${table.subjectType} IN ('certification', 'document', 'control', 'subprocessor')`
		)
	]
);
