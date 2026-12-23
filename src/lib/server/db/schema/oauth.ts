import { sql } from 'drizzle-orm';
import {
	check,
	index,
	jsonb,
	pgTable,
	primaryKey,
	text,
	timestamp,
	uniqueIndex,
	uuid,
	type AnyPgColumn
} from 'drizzle-orm/pg-core';
import { staffUser } from './staff';

/** `host` is the only name shown or logged: the one in `metadata` is the client's own claim. */
export const oauthClient = pgTable('oauth_client', {
	id: uuid('id').primaryKey().defaultRandom(),
	clientIdUrl: text('client_id_url').notNull().unique(),
	host: text('host').notNull(),
	metadata: jsonb('metadata').notNull(),
	fetchedAt: timestamp('fetched_at', { withTimezone: true }).notNull(),
	cacheUntil: timestamp('cache_until', { withTimezone: true }).notNull(),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
});

/**
 * A client an admin registered for an agent that cannot present a metadata document. Its
 * `oauth_client` row is what grants name; a deleted one keeps both rows and loses its secret.
 */
export const oauthRegisteredClient = pgTable('oauth_registered_client', {
	id: uuid('id').primaryKey().defaultRandom(),
	clientId: uuid('client_id')
		.notNull()
		.unique()
		.references(() => oauthClient.id),
	name: text('name').notNull(),
	/** Null until the vendor has shown it, which some do only once they hold the id and secret. */
	redirectUri: text('redirect_uri'),
	secretHash: text('secret_hash'),
	createdByStaffId: uuid('created_by_staff_id').references(() => staffUser.id),
	createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
	secretSetAt: timestamp('secret_set_at', { withTimezone: true }).notNull().defaultNow(),
	deletedAt: timestamp('deleted_at', { withTimezone: true })
});

/** Never deleted: the audit log names it. */
export const oauthGrant = pgTable(
	'oauth_grant',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		staffUserId: uuid('staff_user_id')
			.notNull()
			.references(() => staffUser.id),
		clientId: uuid('client_id')
			.notNull()
			.references(() => oauthClient.id),
		clientHost: text('client_host').notNull(),
		resource: text('resource').notNull(),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
		revokedAt: timestamp('revoked_at', { withTimezone: true }),
		/** The agent acts with the lower of this and the person's current role. */
		consentedRole: text('consented_role').notNull(),
		/** The trusted issuer of an assertion grant; null when a person consented. */
		issuer: text('issuer'),
		reallowedAt: timestamp('reallowed_at', { withTimezone: true }),
		/** Null for SCIM, a refused sign-in, the server or the agent. */
		revokedByStaffId: uuid('revoked_by_staff_id').references(() => staffUser.id),
		revokedReason: text('revoked_reason'),
		/** Compared on reuse, so a reassigned address does not inherit the grant. Never logged. */
		subject: text('subject')
	},
	(table) => [
		index('oauth_grant_staff_user_idx').on(table.staffUserId),
		// Two assertions can arrive at once; this makes the second find the first one's grant.
		uniqueIndex('oauth_grant_live_issuer_uq')
			.on(table.staffUserId, table.clientId, table.resource, table.issuer)
			.where(sql`${table.issuer} IS NOT NULL AND ${table.revokedAt} IS NULL`),
		check(
			'oauth_grant_consented_role_check',
			sql`${table.consentedRole} IN ('admin', 'approver', 'contributor')`
		)
	]
);

export const OAUTH_TOKEN_KINDS = ['code', 'access', 'refresh'] as const;
export type OAuthTokenKind = (typeof OAUTH_TOKEN_KINDS)[number];

/** `used_at` marks a spent code or refresh token, which is how reuse is detected. */
export const oauthToken = pgTable(
	'oauth_token',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		grantId: uuid('grant_id')
			.notNull()
			.references(() => oauthGrant.id),
		/** The refresh token this came from; if both its children renew, two parties hold the grant. */
		parentId: uuid('parent_id').references((): AnyPgColumn => oauthToken.id),
		kind: text('kind').$type<OAuthTokenKind>().notNull(),
		tokenHash: text('token_hash').notNull().unique(),
		codeChallenge: text('code_challenge'),
		redirectUri: text('redirect_uri'),
		expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
		usedAt: timestamp('used_at', { withTimezone: true }),
		/** Set once a spent refresh token got its one extra set in the grace period. */
		reissuedAt: timestamp('reissued_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		index('oauth_token_grant_idx').on(table.grantId),
		index('oauth_token_parent_idx').on(table.parentId),
		// The predicate must stay identical to the sweep's, or Postgres silently ignores the index.
		index('oauth_token_unspent_expires_idx')
			.on(table.expiresAt)
			.where(sql`${table.usedAt} IS NULL`),
		check('oauth_token_kind_check', sql`${table.kind} IN ('code', 'access', 'refresh')`)
	]
);

export const PENDING_ACTION_OUTCOMES = ['confirmed', 'rejected', 'expired', 'failed'] as const;
export type PendingActionOutcome = (typeof PENDING_ACTION_OUTCOMES)[number];
export const CONFIRMED_VIA = ['elicitation', 'console'] as const;
export type ConfirmedVia = (typeof CONFIRMED_VIA)[number];

/** `decided_at` is set on claim, so confirming twice runs it once. */
export const pendingAction = pgTable(
	'pending_action',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		grantId: uuid('grant_id')
			.notNull()
			.references(() => oauthGrant.id),
		operation: text('operation').notNull(),
		input: jsonb('input').notNull(),
		description: text('description').notNull(),
		/** By locale, without English, which `description` holds. */
		descriptions: jsonb('descriptions').$type<Record<string, string>>().notNull().default({}),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
		expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
		decidedAt: timestamp('decided_at', { withTimezone: true }),
		outcome: text('outcome').$type<PendingActionOutcome>(),
		confirmedVia: text('confirmed_via').$type<ConfirmedVia>()
	},
	(table) => [
		index('pending_action_grant_idx').on(table.grantId),
		check(
			'pending_action_outcome_check',
			sql`${table.outcome} IN ('confirmed', 'rejected', 'expired', 'failed')`
		),
		check(
			'pending_action_confirmed_via_check',
			sql`${table.confirmedVia} IN ('elicitation', 'console')`
		)
	]
);

export const oauthAssertionJti = pgTable(
	'oauth_assertion_jti',
	{
		issuer: text('issuer').notNull(),
		jti: text('jti').notNull(),
		expiresAt: timestamp('expires_at', { withTimezone: true }).notNull()
	},
	(table) => [
		primaryKey({ columns: [table.issuer, table.jti] }),
		index('oauth_assertion_jti_expires_idx').on(table.expiresAt)
	]
);
