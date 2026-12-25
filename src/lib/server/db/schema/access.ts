import { sql } from 'drizzle-orm';
import {
	check,
	index,
	integer,
	pgTable,
	primaryKey,
	text,
	timestamp,
	uuid
} from 'drizzle-orm/pg-core';
import type {
	AccessRequestSource,
	AccessRequestStatus,
	AccessRuleAction
} from '../../../access-types';
import { document } from './documents';
import { accessGroup } from './groups';
import { label } from './labels';
import { ndaAcceptance, ndaTemplate } from './nda';
import { requester } from './requesters';
import { staffUser } from './staff';

export type { AccessRequestSource, AccessRequestStatus, AccessRuleAction };

export const accessRule = pgTable(
	'access_rule',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		pattern: text('pattern').notNull(),
		action: text('action').notNull(),
		priority: integer('priority').notNull().default(100),
		requiredLabelId: uuid('required_label_id').references(() => label.id, {
			onDelete: 'restrict'
		}),
		note: text('note'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		index('access_rule_priority_idx').on(table.priority),
		check('access_rule_action_check', sql`${table.action} IN ('auto_approve', 'review', 'deny')`)
	]
);

export const accessRequest = pgTable(
	'access_request',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		requesterId: uuid('requester_id').references(() => requester.id, { onDelete: 'cascade' }),
		status: text('status').notNull().default('unverified'),
		justification: text('justification'),
		source: text('source').notNull().default('portal'),
		// The only place unverified personal data lives.
		submittedEmail: text('submitted_email'),
		submittedName: text('submitted_name'),
		submittedCompany: text('submitted_company'),
		decidedByStaffId: uuid('decided_by_staff_id').references(() => staffUser.id, {
			onDelete: 'set null'
		}),
		decidedAt: timestamp('decided_at', { withTimezone: true }),
		reason: text('reason'),
		// The decision form carries this value back, so submitting it twice asks once.
		questionAskedAt: timestamp('question_asked_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		index('access_request_status_idx').on(table.status, table.createdAt),
		index('access_request_requester_idx').on(table.requesterId),
		// Must stay identical to `listRequestsForAdmin`'s predicate and order, or it is silently
		// unused.
		index('access_request_created_idx')
			.on(table.createdAt.desc().nullsFirst())
			.where(sql`${table.status} <> 'unverified'`),
		check(
			'access_request_status_check',
			sql`${table.status} IN ('unverified', 'pending', 'info_requested', 'approved', 'denied')`
		),
		check('access_request_source_check', sql`${table.source} IN ('portal', 'invite')`),
		// A CASE, as an equivalence would let a verified row keep its submitted email.
		check(
			'access_request_verification_check',
			sql`CASE WHEN ${table.status} = 'unverified'
			         THEN ${table.requesterId} IS NULL AND ${table.submittedEmail} IS NOT NULL
			         ELSE ${table.requesterId} IS NOT NULL AND ${table.submittedEmail} IS NULL
			    END`
		)
	]
);

export const accessRequestDocument = pgTable(
	'access_request_document',
	{
		requestId: uuid('request_id')
			.notNull()
			.references(() => accessRequest.id, { onDelete: 'cascade' }),
		documentId: uuid('document_id')
			.notNull()
			.references(() => document.id, { onDelete: 'cascade' })
	},
	(table) => [primaryKey({ columns: [table.requestId, table.documentId] })]
);

export const accessRequestQuestion = pgTable(
	'access_request_question',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		requestId: uuid('request_id')
			.notNull()
			.references(() => accessRequest.id, { onDelete: 'cascade' }),
		// The transaction's time, as on the `access_request.info_requested` event written with it.
		askedAt: timestamp('asked_at', { withTimezone: true }).notNull().defaultNow(),
		text: text('text').notNull()
	},
	(table) => [index('access_request_question_request_idx').on(table.requestId)]
);

export const accessGrant = pgTable(
	'access_grant',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		requesterId: uuid('requester_id')
			.notNull()
			.references(() => requester.id, { onDelete: 'cascade' }),
		requestId: uuid('request_id').references(() => accessRequest.id, { onDelete: 'set null' }),
		// Stored as approved: the default setting may change before the grant starts.
		termDays: integer('term_days').notNull(),
		grantedAt: timestamp('granted_at', { withTimezone: true }).notNull().defaultNow(),
		expiresAt: timestamp('expires_at', { withTimezone: true }),
		revokedAt: timestamp('revoked_at', { withTimezone: true }),
		revokedByStaffId: uuid('revoked_by_staff_id').references(() => staffUser.id, {
			onDelete: 'set null'
		}),
		expiryReminderSentAt: timestamp('expiry_reminder_sent_at', { withTimezone: true }),
		/** Stored, not derived: a longer setting would revive grants that had already lapsed. */
		acceptanceDueAt: timestamp('acceptance_due_at', { withTimezone: true }),
		/** Not `expiry_reminder_sent_at`: stamping that early would suppress the expiry reminder. */
		acceptanceReminderSentAt: timestamp('acceptance_reminder_sent_at', { withTimezone: true }),
		closedAt: timestamp('closed_at', { withTimezone: true })
	},
	(table) => [
		index('access_grant_requester_idx').on(table.requesterId),
		index('access_grant_request_idx').on(table.requestId),
		index('access_grant_expires_idx').on(table.expiresAt),
		check('access_grant_term_days_check', sql`${table.termDays} >= 1`),
		// Without a deadline, no sweep would ever find a grant that waits on an acceptance.
		check(
			'access_grant_inert_check',
			sql`${table.expiresAt} IS NOT NULL OR ${table.acceptanceDueAt} IS NOT NULL`
		)
	]
);

export const accessGrantDocument = pgTable(
	'access_grant_document',
	{
		grantId: uuid('grant_id')
			.notNull()
			.references(() => accessGrant.id, { onDelete: 'cascade' }),
		documentId: uuid('document_id')
			.notNull()
			.references(() => document.id, { onDelete: 'cascade' })
	},
	(table) => [primaryKey({ columns: [table.grantId, table.documentId] })]
);

/** A set, not a ranked ceiling: a tier added later must not widen live grants. */
const scopeTierCheck = sql`tier IN ('request', 'nda')`;

export const accessRequestTier = pgTable(
	'access_request_tier',
	{
		requestId: uuid('request_id')
			.notNull()
			.references(() => accessRequest.id, { onDelete: 'cascade' }),
		tier: text('tier').notNull()
	},
	(table) => [
		primaryKey({ columns: [table.requestId, table.tier] }),
		check('access_request_tier_check', scopeTierCheck)
	]
);

export const accessGrantTier = pgTable(
	'access_grant_tier',
	{
		grantId: uuid('grant_id')
			.notNull()
			.references(() => accessGrant.id, { onDelete: 'cascade' }),
		tier: text('tier').notNull()
	},
	(table) => [
		primaryKey({ columns: [table.grantId, table.tier] }),
		check('access_grant_tier_check', scopeTierCheck)
	]
);

/** RESTRICT: a cascade would silently narrow live grants when a group is deleted. */
export const accessGrantGroup = pgTable(
	'access_grant_group',
	{
		grantId: uuid('grant_id')
			.notNull()
			.references(() => accessGrant.id, { onDelete: 'cascade' }),
		groupId: uuid('group_id')
			.notNull()
			.references(() => accessGroup.id, { onDelete: 'restrict' })
	},
	(table) => [primaryKey({ columns: [table.grantId, table.groupId] })]
);

export const accessRuleTier = pgTable(
	'access_rule_tier',
	{
		ruleId: uuid('rule_id')
			.notNull()
			.references(() => accessRule.id, { onDelete: 'cascade' }),
		tier: text('tier').notNull()
	},
	(table) => [
		primaryKey({ columns: [table.ruleId, table.tier] }),
		check('access_rule_tier_check', scopeTierCheck)
	]
);

/** A waiver is a recorded row: an omitted requirement would be imposed again at delivery. */
export const accessGrantNda = pgTable(
	'access_grant_nda',
	{
		grantId: uuid('grant_id')
			.notNull()
			.references(() => accessGrant.id, { onDelete: 'cascade' }),
		ndaTemplateId: uuid('nda_template_id')
			.notNull()
			.references(() => ndaTemplate.id, { onDelete: 'restrict' }),
		disposition: text('disposition').notNull(),
		decidedByStaffId: uuid('decided_by_staff_id').references(() => staffUser.id, {
			onDelete: 'set null'
		}),
		reason: text('reason')
	},
	(table) => [
		primaryKey({ columns: [table.grantId, table.ndaTemplateId] }),
		check('access_grant_nda_disposition_check', sql`${table.disposition} IN ('required', 'waived')`)
	]
);

/** Written by activation, which can come months after the acceptance it relies on. */
export const accessGrantAcceptance = pgTable(
	'access_grant_acceptance',
	{
		grantId: uuid('grant_id')
			.notNull()
			.references(() => accessGrant.id, { onDelete: 'cascade' }),
		acceptanceId: uuid('acceptance_id')
			.notNull()
			.references(() => ndaAcceptance.id, { onDelete: 'restrict' })
	},
	(table) => [primaryKey({ columns: [table.grantId, table.acceptanceId] })]
);
