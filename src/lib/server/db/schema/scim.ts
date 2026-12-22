import { sql } from 'drizzle-orm';
import { boolean, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { staffUser } from './staff';

/** Apart from `staff_user`: the IdP can provision a person who has never signed in. */
export const scimUser = pgTable(
	'scim_user',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		userName: text('user_name').notNull(),
		externalId: text('external_id'),
		displayName: text('display_name'),
		active: boolean('active').notNull().default(true),
		staffUserId: uuid('staff_user_id').references(() => staffUser.id, { onDelete: 'set null' }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		// SCIM's `userName` is case-insensitive (RFC 7643 §4.1.1).
		uniqueIndex('scim_user_user_name_idx').on(sql`lower(${table.userName})`),
		uniqueIndex('scim_user_staff_user_idx').on(table.staffUserId)
	]
);

/** Revoked rather than deleted: the audit log names it as an actor. */
export const scimSecret = pgTable('scim_secret', {
	id: uuid('id').primaryKey().defaultRandom(),
	secretHash: text('secret_hash').notNull().unique(),
	createdByStaffId: uuid('created_by_staff_id')
		.notNull()
		.references(() => staffUser.id),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	revokedAt: timestamp('revoked_at', { withTimezone: true }),
	lastUsedAt: timestamp('last_used_at', { withTimezone: true })
});
