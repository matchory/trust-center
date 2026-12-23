import { sql } from 'drizzle-orm';
import {
	bigint,
	check,
	date,
	index,
	integer,
	jsonb,
	pgTable,
	primaryKey,
	text,
	timestamp,
	uuid
} from 'drizzle-orm/pg-core';
import { staffUser } from './staff';

/** Never deleted, only disabled: the audit log names it. */
export const servicePrincipal = pgTable(
	'service_principal',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		clientId: text('client_id').notNull().unique(),
		name: text('name').notNull(),
		description: text('description').notNull().default(''),
		scopes: text('scopes').array().notNull(),
		createdByStaffId: uuid('created_by_staff_id')
			.notNull()
			.references(() => staffUser.id),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
		disabledAt: timestamp('disabled_at', { withTimezone: true }),
		lastUsedAt: timestamp('last_used_at', { withTimezone: true })
	},
	(table) => [
		// Kept in sync with `SCOPES` (`src/lib/scopes.ts`) by hand.
		check(
			'service_principal_scopes_check',
			sql`${table.scopes} <@ ARRAY['content:read', 'content:write', 'content:publish', 'activity:read', 'facts:write', 'insights:read']::text[]`
		)
	]
);

export type CredentialKind = 'secret' | 'key' | 'bearer';

/** Revoked rather than deleted: tokens and audit rows name it. */
export const servicePrincipalCredential = pgTable(
	'service_principal_credential',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		principalId: uuid('principal_id')
			.notNull()
			.references(() => servicePrincipal.id),
		kind: text('kind').$type<CredentialKind>().notNull(),
		secretHash: text('secret_hash').unique(),
		publicJwk: jsonb('public_jwk'),
		alg: text('alg').$type<'RS256' | 'ES256' | 'EdDSA'>(),
		createdByStaffId: uuid('created_by_staff_id')
			.notNull()
			.references(() => staffUser.id),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		expiresAt: timestamp('expires_at', { withTimezone: true }),
		revokedAt: timestamp('revoked_at', { withTimezone: true }),
		lastUsedAt: timestamp('last_used_at', { withTimezone: true })
	},
	(table) => [
		index('service_principal_credential_principal_idx').on(table.principalId),
		check(
			'service_principal_credential_kind_check',
			sql`${table.kind} IN ('secret', 'key', 'bearer')`
		),
		check(
			'service_principal_credential_alg_check',
			sql`${table.alg} IN ('RS256', 'ES256', 'EdDSA')`
		),
		check(
			'service_principal_credential_shape_check',
			sql`(${table.kind} IN ('secret', 'bearer') AND ${table.secretHash} IS NOT NULL AND ${table.publicJwk} IS NULL AND ${table.alg} IS NULL) OR (${table.kind} = 'key' AND ${table.secretHash} IS NULL AND ${table.publicJwk} IS NOT NULL AND ${table.alg} IS NOT NULL)`
		)
	]
);

export const servicePrincipalToken = pgTable(
	'service_principal_token',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		credentialId: uuid('credential_id')
			.notNull()
			.references(() => servicePrincipalCredential.id),
		principalId: uuid('principal_id')
			.notNull()
			.references(() => servicePrincipal.id),
		tokenHash: text('token_hash').notNull().unique(),
		scopes: text('scopes').array().notNull(),
		resource: text('resource').notNull(),
		expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		index('service_principal_token_expires_idx').on(table.expiresAt),
		index('service_principal_token_credential_idx').on(table.credentialId)
	]
);

/** Not in the audit log, where a client polling every minute would leave permanent rows. */
export const servicePrincipalRead = pgTable(
	'service_principal_read',
	{
		principalId: uuid('principal_id')
			.notNull()
			.references(() => servicePrincipal.id),
		day: date('day').notNull(),
		count: integer('count').notNull().default(0),
		firstSeq: bigint('first_seq', { mode: 'bigint' }),
		lastSeq: bigint('last_seq', { mode: 'bigint' })
	},
	(table) => [primaryKey({ columns: [table.principalId, table.day] })]
);
