import { index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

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
