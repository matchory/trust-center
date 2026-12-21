import { sql } from 'drizzle-orm';
import { boolean, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { staffUser } from './staff';

/**
 * What the IdP's SCIM client has provisioned: one row per SCIM `User` resource,
 * and nothing that decides a role.
 *
 * A table of its own rather than columns on `staff_user`, because the two have
 * different writers with different ideas of truth (issue #5). `staff_user` is
 * written by just-in-time login, which owns profile and role; this is written
 * by SCIM, which owns exactly one fact — whether the IdP still wants the person
 * to have access. A SCIM `User` can also exist before anyone has signed in,
 * when there is no `staff_user` row and no `sub` to key one by.
 *
 * The bridge is `staff_user_id`, set when a login's `OIDC_USERNAME_CLAIM`
 * matches `user_name`, and kept through a later rename of either side.
 */
export const scimUser = pgTable(
	'scim_user',
	{
		// The SCIM resource id the IdP addresses this user by.
		id: uuid('id').primaryKey().defaultRandom(),
		userName: text('user_name').notNull(),
		externalId: text('external_id'),
		displayName: text('display_name'),
		active: boolean('active').notNull().default(true),
		// SET NULL, never CASCADE: no path deletes a staff_user, and if one ever
		// did, losing the IdP's record of the person with it would be wrong.
		staffUserId: uuid('staff_user_id').references(() => staffUser.id, { onDelete: 'set null' }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		// SCIM's `userName` is case-insensitive (RFC 7643 §4.1.1), so two rows
		// differing only in case are one user and a second POST is a conflict.
		uniqueIndex('scim_user_user_name_idx').on(sql`lower(${table.userName})`),
		// One IdP record per staff member, so deactivation has one answer.
		uniqueIndex('scim_user_staff_user_idx').on(table.staffUserId)
	]
);

/**
 * The bearer secret the IdP's SCIM client presents. Not an API client: it
 * reaches `/auth/scim` and nothing else, and nothing else reaches that. Only a
 * SHA-256 of it is kept. Revoked rather than deleted, because the audit log
 * names it as an actor for the life of the log.
 */
export const scimSecret = pgTable('scim_secret', {
	id: uuid('id').primaryKey().defaultRandom(),
	secretHash: text('secret_hash').notNull().unique(),
	createdByStaffId: uuid('created_by_staff_id')
		.notNull()
		.references(() => staffUser.id),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	revokedAt: timestamp('revoked_at', { withTimezone: true }),
	// Coarsened to five minutes by the writer, as every `last_used_at` is.
	lastUsedAt: timestamp('last_used_at', { withTimezone: true })
});
