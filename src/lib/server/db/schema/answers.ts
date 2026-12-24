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
		categoryId: uuid('category_id')
			.notNull()
			.references(() => answerCategory.id, { onDelete: 'restrict' }),
		published: boolean('published').notNull().default(false),
		tier: text('tier').notNull().default('request'),
		position: integer('position').notNull().default(0),
		ownerStaffId: uuid('owner_staff_id').references(() => staffUser.id, { onDelete: 'set null' }),
		// Null follows DEFAULT_REVIEW_INTERVAL_DAYS, including later changes to it.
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
		// Moves only for changes a reader sees; the portal shows it as "Last updated".
		contentChangedAt: timestamp('content_changed_at', { withTimezone: true })
			.notNull()
			.defaultNow(),
		// Moves only for question or answer text: a review counts until the text changes.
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
		normalized: text('normalized').notNull(),
		answer: text('answer').notNull()
	},
	(table) => [primaryKey({ columns: [table.answerId, table.locale] })]
);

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

/** No foreign key: it points into one of three tables by `kind`, and may dangle. */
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
