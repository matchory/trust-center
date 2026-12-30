import { sql } from 'drizzle-orm';
import { check, pgTable, text, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import type { ChannelKind } from './egress';
import { staffUser } from './staff';

/** The Slack or Teams account a staff member proved to hold. */
export const chatAccount = pgTable(
	'chat_account',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		staffUserId: uuid('staff_user_id')
			.notNull()
			.references(() => staffUser.id, { onDelete: 'cascade' }),
		kind: text('kind').$type<ChannelKind>().notNull(),
		/** Slack's workspace or Teams' tenant. */
		tenantId: text('tenant_id').notNull(),
		userId: text('user_id').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		unique('chat_account_user_key').on(table.kind, table.tenantId, table.userId),
		unique('chat_account_staff_key').on(table.staffUserId, table.kind),
		check('chat_account_kind_check', sql`${table.kind} IN ('slack', 'teams')`)
	]
);

/** One at a time for a person: a new code replaces the one before. */
export const chatLinkCode = pgTable('chat_link_code', {
	staffUserId: uuid('staff_user_id')
		.primaryKey()
		.references(() => staffUser.id, { onDelete: 'cascade' }),
	codeHash: text('code_hash').notNull().unique(),
	expiresAt: timestamp('expires_at', { withTimezone: true }).notNull()
});
