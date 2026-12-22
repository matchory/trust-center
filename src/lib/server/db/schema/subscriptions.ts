import { sql } from 'drizzle-orm';
import { check, index, pgTable, primaryKey, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { subprocessor } from './subprocessors';
import { updatePost } from './updates';

/** No foreign key to `requester`: an erased person must not lead back to a mailing list. */
export const subscription = pgTable(
	'subscription',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		// Lowercased before insert, so the unique constraint is case-insensitive.
		email: text('email').notNull().unique(),
		locale: text('locale').notNull(),
		confirmTokenHash: text('confirm_token_hash').unique(),
		confirmExpiresAt: timestamp('confirm_expires_at', { withTimezone: true }),
		confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
		lastNotifiedAt: timestamp('last_notified_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		index('subscription_confirm_expires_idx')
			.on(table.confirmExpiresAt)
			.where(sql`${table.confirmedAt} IS NULL`),
		index('subscription_last_notified_idx')
			.on(table.lastNotifiedAt)
			.where(sql`${table.confirmedAt} IS NOT NULL`),
		check(
			'subscription_confirm_token_check',
			sql`(${table.confirmedAt} IS NULL) = (${table.confirmTokenHash} IS NOT NULL)`
		),
		check(
			'subscription_confirm_expires_check',
			sql`(${table.confirmedAt} IS NULL) = (${table.confirmExpiresAt} IS NOT NULL)`
		),
		check(
			'subscription_cursor_check',
			sql`(${table.confirmedAt} IS NULL) = (${table.lastNotifiedAt} IS NULL)`
		)
	]
);

/** Digests only. Tokens never expire, so an old mail's unsubscribe link keeps working. */
export const subscriptionManageToken = pgTable(
	'subscription_manage_token',
	{
		tokenHash: text('token_hash').primaryKey(),
		subscriptionId: uuid('subscription_id')
			.notNull()
			.references(() => subscription.id, { onDelete: 'cascade' }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [index('subscription_manage_token_subscription_idx').on(table.subscriptionId)]
);

export const subscriptionTopic = pgTable(
	'subscription_topic',
	{
		subscriptionId: uuid('subscription_id')
			.notNull()
			.references(() => subscription.id, { onDelete: 'cascade' }),
		topic: text('topic').notNull()
	},
	(table) => [
		primaryKey({ columns: [table.subscriptionId, table.topic] }),
		check(
			'subscription_topic_check',
			sql`${table.topic} IN ('document', 'subprocessor', 'certification', 'advisory')`
		)
	]
);

export const updatePostSubprocessor = pgTable(
	'update_post_subprocessor',
	{
		postId: uuid('post_id')
			.notNull()
			.references(() => updatePost.id, { onDelete: 'cascade' }),
		subprocessorId: uuid('subprocessor_id')
			.notNull()
			.references(() => subprocessor.id, { onDelete: 'cascade' }),
		direction: text('direction').notNull()
	},
	(table) => [
		primaryKey({ columns: [table.postId, table.subprocessorId] }),
		check(
			'update_post_subprocessor_direction_check',
			sql`${table.direction} IN ('added', 'removed')`
		)
	]
);
