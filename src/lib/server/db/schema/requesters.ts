import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { accessRequest } from './access';

export const requester = pgTable(
	'requester',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		// Lowercased before insert, so the unique constraint is case-insensitive.
		email: text('email').notNull().unique(),
		name: text('name').notNull(),
		company: text('company').notNull(),
		companyDomain: text('company_domain').notNull(),
		locale: text('locale').notNull(),
		notes: text('notes'),
		firstSeenAt: timestamp('first_seen_at', { withTimezone: true }).notNull().defaultNow(),
		// An erased requester keeps its row, blanked, for the grants and requests that reference it.
		purgedAt: timestamp('purged_at', { withTimezone: true })
	},
	(table) => [index('requester_company_domain_idx').on(table.companyDomain)]
);

export const MAGIC_LINK_PURPOSES = ['verify_request', 'sign_in'] as const;
export type MagicLinkPurpose = (typeof MAGIC_LINK_PURPOSES)[number];

export const magicLink = pgTable(
	'magic_link',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		tokenHash: text('token_hash').notNull().unique(),
		requesterId: uuid('requester_id').references(() => requester.id, { onDelete: 'cascade' }),
		// Typed as AnyPgColumn to break the import cycle with access.ts.
		requestId: uuid('request_id').references((): AnyPgColumn => accessRequest.id, {
			onDelete: 'cascade'
		}),
		purpose: text('purpose').notNull(),
		expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
		consumedAt: timestamp('consumed_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		index('magic_link_expires_idx').on(table.expiresAt),
		// For the cascades of a deleted request or requester.
		index('magic_link_request_idx').on(table.requestId),
		index('magic_link_requester_idx').on(table.requesterId),
		check('magic_link_purpose_check', sql`${table.purpose} IN ('verify_request', 'sign_in')`),
		check(
			'magic_link_requester_check',
			sql`(${table.purpose} = 'sign_in') = (${table.requesterId} IS NOT NULL)`
		)
	]
);

export const requesterSession = pgTable(
	'requester_session',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		tokenHash: text('token_hash').notNull().unique(),
		requesterId: uuid('requester_id')
			.notNull()
			.references(() => requester.id, { onDelete: 'cascade' }),
		expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
		revokedAt: timestamp('revoked_at', { withTimezone: true }),
		ip: text('ip'),
		ua: text('ua'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		index('requester_session_requester_idx').on(table.requesterId),
		index('requester_session_expires_idx').on(table.expiresAt)
	]
);
