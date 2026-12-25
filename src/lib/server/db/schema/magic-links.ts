import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { accessRequest } from './access';
import { requester } from './requesters';

export const MAGIC_LINK_PURPOSES = ['verify_request', 'sign_in'] as const;
export type MagicLinkPurpose = (typeof MAGIC_LINK_PURPOSES)[number];

export const magicLink = pgTable(
	'magic_link',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		tokenHash: text('token_hash').notNull().unique(),
		requesterId: uuid('requester_id').references(() => requester.id, { onDelete: 'cascade' }),
		requestId: uuid('request_id').references(() => accessRequest.id, {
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
