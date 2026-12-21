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

/**
 * A machine identity that calls `/api/v2` on its own account (S1b). Never
 * deleted: audit rows and companion columns name it for the life of the log, so
 * it is disabled (`disabled_at`) instead, and nothing here has an `ON DELETE`.
 */
export const servicePrincipal = pgTable(
	'service_principal',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		// `tcp_…`, what a client presents to identify itself.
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
		// Kept in sync with `SCOPES` (`src/lib/scopes.ts`) by hand. No non-empty
		// check: a principal can be registered before it is given anything.
		check(
			'service_principal_scopes_check',
			sql`${table.scopes} <@ ARRAY['content:read', 'content:write', 'content:publish', 'activity:read', 'facts:write']::text[]`
		)
	]
);

export type CredentialKind = 'secret' | 'key' | 'bearer';

/**
 * How a principal proves itself: a client secret or a public key for
 * `private_key_jwt`, each exchanged for a short-lived token, or a static bearer
 * secret presented on every call, for a caller that can only send a fixed
 * header. Of either secret only the SHA-256 is kept. Revoked rather than deleted, so a token
 * and an audit row can still name the credential that issued it.
 */
export const servicePrincipalCredential = pgTable(
	'service_principal_credential',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		principalId: uuid('principal_id')
			.notNull()
			.references(() => servicePrincipal.id),
		kind: text('kind').$type<CredentialKind>().notNull(),
		// SHA-256, hex, of the whole `tcs_…` or `tcb_…` secret.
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
		// A credential is one kind or the other, never a mixture: a `secret` row
		// holding a key would be a row two verifiers read differently.
		check(
			'service_principal_credential_shape_check',
			sql`(${table.kind} IN ('secret', 'bearer') AND ${table.secretHash} IS NOT NULL AND ${table.publicJwk} IS NULL AND ${table.alg} IS NULL) OR (${table.kind} = 'key' AND ${table.secretHash} IS NULL AND ${table.publicJwk} IS NOT NULL AND ${table.alg} IS NOT NULL)`
		)
	]
);

/**
 * An access token issued to a principal (`tct_…`, 15 minutes, no refresh). A
 * table of its own so `oauth_token` and its queries stay untouched. No cascade
 * from the credential: the expiry sweep deletes tokens, nothing else does.
 */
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

/**
 * Per-client, per-day evidence that the activity feed was read and which rows
 * it covered.
 *
 * Deliberately NOT the audit log (spec §8.2): `audit_event` forbids DELETE and
 * `retention.ts` does not sweep it, so a consumer polling every minute would
 * write permanent rows forever. This table is ordinary — deletable, sweepable —
 * because it is operational evidence about an integration, not a record of a
 * decision about a person.
 */
export const servicePrincipalRead = pgTable(
	'service_principal_read',
	{
		principalId: uuid('principal_id')
			.notNull()
			.references(() => servicePrincipal.id),
		day: date('day').notNull(),
		count: integer('count').notNull().default(0),
		// The seq span the client saw that day. Null when every call that day
		// returned an empty page.
		firstSeq: bigint('first_seq', { mode: 'bigint' }),
		lastSeq: bigint('last_seq', { mode: 'bigint' })
	},
	(table) => [primaryKey({ columns: [table.principalId, table.day] })]
);
