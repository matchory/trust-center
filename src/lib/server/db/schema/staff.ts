import { sql } from 'drizzle-orm';
import { check, index, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export const staffUser = pgTable(
	'staff_user',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		oidcSub: text('oidc_sub').notNull().unique(),
		email: text('email').notNull(),
		// The OIDC_USERNAME_CLAIM value at the last login, which SCIM's `userName`
		// is matched against. Null for a login whose IdP did not release it.
		idpUsername: text('idp_username'),
		name: text('name').notNull(),
		role: text('role').notNull(),
		lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
		disabledAt: timestamp('disabled_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		check('staff_user_role_check', sql`${table.role} IN ('admin', 'approver', 'contributor')`),
		// Deactivation finds every row a SCIM userName names, case-insensitively.
		index('staff_user_idp_username_idx').on(sql`lower(${table.idpUsername})`)
	]
);

export const staffSession = pgTable(
	'staff_session',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		tokenHash: text('token_hash').notNull().unique(),
		staffUserId: uuid('staff_user_id')
			.notNull()
			.references(() => staffUser.id, { onDelete: 'cascade' }),
		expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
		revokedAt: timestamp('revoked_at', { withTimezone: true }),
		ip: text('ip'),
		ua: text('ua'),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		index('staff_session_user_idx').on(table.staffUserId),
		// The cleanup job deletes by expiry. Without this it scans, and every
		// session validation scans past the expired rows that accumulate.
		index('staff_session_expires_idx').on(table.expiresAt)
	]
);
