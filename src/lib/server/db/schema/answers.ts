import { sql } from 'drizzle-orm';
import {
	boolean,
	check,
	index,
	integer,
	pgTable,
	primaryKey,
	text,
	timestamp,
	unique,
	uuid
} from 'drizzle-orm/pg-core';
import { servicePrincipal } from './service-principals';
import { staffUser } from './staff';

export const answerCategory = pgTable('answer_category', {
	id: uuid('id').primaryKey().defaultRandom(),
	slug: text('slug').notNull().unique(),
	position: integer('position').notNull().default(0),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
});

export const answerCategoryTranslation = pgTable(
	'answer_category_translation',
	{
		categoryId: uuid('category_id')
			.notNull()
			.references(() => answerCategory.id, { onDelete: 'cascade' }),
		locale: text('locale').notNull(),
		name: text('name').notNull()
	},
	(table) => [primaryKey({ columns: [table.categoryId, table.locale] })]
);

export const answer = pgTable(
	'answer',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		slug: text('slug').notNull().unique(),
		// RESTRICT: deleting a category must not take its answers with it.
		categoryId: uuid('category_id')
			.notNull()
			.references(() => answerCategory.id, { onDelete: 'restrict' }),
		// Unpublished by default: an answer written for a questionnaire reaches a
		// reader only when somebody decides it should. Unpublished is staff-only
		// whatever the tier says.
		published: boolean('published').notNull().default(false),
		tier: text('tier').notNull().default('request'),
		position: integer('position').notNull().default(0),
		ownerStaffId: uuid('owner_staff_id').references(() => staffUser.id, { onDelete: 'set null' }),
		// Null is the default interval (DEFAULT_REVIEW_INTERVAL_DAYS), so changing
		// the default moves every answer that never chose its own.
		reviewIntervalDays: integer('review_interval_days'),
		reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
		reviewedByStaffId: uuid('reviewed_by_staff_id').references(() => staffUser.id, {
			onDelete: 'set null'
		}),
		autoSendApprovedAt: timestamp('auto_send_approved_at', { withTimezone: true }),
		autoSendApprovedByStaffId: uuid('auto_send_approved_by_staff_id').references(
			() => staffUser.id,
			{ onDelete: 'set null' }
		),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
		// When something a reader of the answer sees last changed: its text, its
		// publication, its tier or its category. Not a review, an approval, a
		// reference or the bookkeeping `updated_at` also moves for: the portal's
		// "Last updated" must not move for a change no visitor can see.
		contentChangedAt: timestamp('content_changed_at', { withTimezone: true })
			.notNull()
			.defaultNow(),
		// When a question or answer text last changed, and nothing else. A review
		// is of the text, so an approval counts only for a text reviewed since
		// (`answerState`); publishing after the review, or moving the answer to
		// another tier or category, leaves what the reviewer read as it was.
		textChangedAt: timestamp('text_changed_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		index('answer_category_idx').on(table.categoryId),
		check('answer_tier_check', sql`${table.tier} IN ('public', 'request', 'nda')`),
		check('answer_review_interval_check', sql`${table.reviewIntervalDays} BETWEEN 1 AND 1095`)
	]
);

export const answerTranslation = pgTable(
	'answer_translation',
	{
		answerId: uuid('answer_id')
			.notNull()
			.references(() => answer.id, { onDelete: 'cascade' }),
		locale: text('locale').notNull(),
		question: text('question').notNull(),
		answer: text('answer').notNull()
	},
	(table) => [primaryKey({ columns: [table.answerId, table.locale] })]
);

/** Another wording of an answer's question, matched on its normalised form. */
export const answerVariant = pgTable(
	'answer_variant',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		answerId: uuid('answer_id')
			.notNull()
			.references(() => answer.id, { onDelete: 'cascade' }),
		locale: text('locale').notNull(),
		question: text('question').notNull(),
		normalized: text('normalized').notNull(),
		source: text('source').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		unique('answer_variant_unique').on(table.answerId, table.locale, table.normalized),
		check(
			'answer_variant_source_check',
			sql`${table.source} IN ('staff', 'agent', 'import', 'service')`
		)
	]
);

/**
 * What became of an answer offered for a question. A signal, not a decision:
 * the row carries its actor and is not an audit event.
 */
export const answerOutcome = pgTable(
	'answer_outcome',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		answerId: uuid('answer_id')
			.notNull()
			.references(() => answer.id, { onDelete: 'cascade' }),
		locale: text('locale').notNull(),
		question: text('question').notNull(),
		normalized: text('normalized').notNull(),
		outcome: text('outcome').notNull(),
		source: text('source').notNull(),
		staffUserId: uuid('staff_user_id').references(() => staffUser.id, { onDelete: 'set null' }),
		// No `ON DELETE`: a principal is never deleted.
		servicePrincipalId: uuid('service_principal_id').references(() => servicePrincipal.id),
		at: timestamp('at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		index('answer_outcome_answer_idx').on(table.answerId),
		index('answer_outcome_question_idx').on(table.locale, table.normalized),
		check(
			'answer_outcome_outcome_check',
			sql`${table.outcome} IN ('accepted', 'edited', 'rejected_match', 'rejected_answer')`
		),
		// `buyer_agent` is unused until a buyer's agent can ask; it is here so that
		// needs no migration, and it never counts towards acceptance.
		check(
			'answer_outcome_source_check',
			sql`${table.source} IN ('staff', 'agent', 'buyer_agent', 'service')`
		),
		check(
			'answer_outcome_actor_check',
			sql`num_nonnulls(${table.staffUserId}, ${table.servicePrincipalId}) <= 1`
		)
	]
);

/** A question the library had no answer for, counted per normalised wording. */
export const answerGap = pgTable(
	'answer_gap',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		locale: text('locale').notNull(),
		question: text('question').notNull(),
		normalized: text('normalized').notNull(),
		count: integer('count').notNull().default(1),
		firstAt: timestamp('first_at', { withTimezone: true }).notNull().defaultNow(),
		lastAt: timestamp('last_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [unique('answer_gap_unique').on(table.locale, table.normalized)]
);

/**
 * What an answer rests on. `targetId` is deliberately not a foreign key: it
 * points into one of three tables by `kind`, so reads join on the kind's table
 * and drop a row whose target has gone.
 */
export const answerReference = pgTable(
	'answer_reference',
	{
		answerId: uuid('answer_id')
			.notNull()
			.references(() => answer.id, { onDelete: 'cascade' }),
		kind: text('kind').notNull(),
		targetId: uuid('target_id').notNull()
	},
	(table) => [
		primaryKey({ columns: [table.answerId, table.kind, table.targetId] }),
		check(
			'answer_reference_kind_check',
			sql`${table.kind} IN ('control', 'document', 'certification')`
		)
	]
);

/** One answer per framework question: the key is the question, not the pair. */
export const answerFrameworkRef = pgTable(
	'answer_framework_ref',
	{
		framework: text('framework').notNull(),
		ref: text('ref').notNull(),
		answerId: uuid('answer_id')
			.notNull()
			.references(() => answer.id, { onDelete: 'cascade' })
	},
	(table) => [
		primaryKey({ columns: [table.framework, table.ref] }),
		check('answer_framework_ref_framework_check', sql`${table.framework} IN ('caiq-v4', 'hecvat')`)
	]
);
