import { sql } from 'drizzle-orm';
import {
	check,
	index,
	jsonb,
	pgTable,
	text,
	timestamp,
	uuid,
	type AnyPgColumn
} from 'drizzle-orm/pg-core';
import { staffUser } from './staff';

/**
 * An agent's client, identified by the HTTPS URL of its Client ID Metadata
 * Document (operations spec §Identity and OAuth). `host` is the document's
 * host and the only name the consent page and the audit log use for the
 * client: the self-declared name in `metadata` is the client's own claim.
 */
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
 * A person's consent for one client to act as them against one resource.
 * Never deleted: `audit_event.actor_grant_id` names it for the life of the
 * log. `client_host` is copied at consent so the grant still names its client
 * after the client row is refreshed or cleaned up.
 */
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
		/**
		 * The role the consent page said the agent would act with. The agent acts
		 * with the lower of this and the person's role at the time of each call,
		 * so a promotion reaches an agent only through a new consent, and a
		 * demotion with the person's next sign-in, which is what writes their
		 * role. No default: a grant states what was consented to.
		 */
		consentedRole: text('consented_role').notNull()
	},
	(table) => [
		index('oauth_grant_staff_user_idx').on(table.staffUserId),
		check('oauth_grant_consented_role_check', sql`${table.consentedRole} IN ('admin', 'approver')`)
	]
);

export const OAUTH_TOKEN_KINDS = ['code', 'access', 'refresh'] as const;
export type OAuthTokenKind = (typeof OAUTH_TOKEN_KINDS)[number];

/**
 * Authorization codes, access tokens and refresh tokens, stored as SHA-256
 * digests like `api_token.token_hash`: the token itself is never kept. A code
 * carries its PKCE challenge and redirect URI; `used_at` marks a code or a
 * rotated refresh token spent, which is how reuse is detected.
 */
export const oauthToken = pgTable(
	'oauth_token',
	{
		id: uuid('id').primaryKey().defaultRandom(),
		grantId: uuid('grant_id')
			.notNull()
			.references(() => oauthGrant.id),
		/**
		 * The refresh token a refresh token was issued from. A token presented
		 * twice inside the grace period is the parent of two, and both of those
		 * being renewed is how two holders of one grant are told from one client
		 * that raced itself (`refresh` in oauth/tokens.ts).
		 */
		parentId: uuid('parent_id').references((): AnyPgColumn => oauthToken.id),
		kind: text('kind').$type<OAuthTokenKind>().notNull(),
		tokenHash: text('token_hash').notNull().unique(),
		codeChallenge: text('code_challenge'),
		redirectUri: text('redirect_uri'),
		expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
		usedAt: timestamp('used_at', { withTimezone: true }),
		/**
		 * Set when a spent refresh token, presented again within the grace
		 * period, was issued its one extra token set; a second re-presentation
		 * finds it set and is refused.
		 */
		reissuedAt: timestamp('reissued_at', { withTimezone: true }),
		createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow()
	},
	(table) => [
		index('oauth_token_grant_idx').on(table.grantId),
		// A token's siblings are read on every refresh, and its children looked
		// for by the foreign key on every delete.
		index('oauth_token_parent_idx').on(table.parentId),
		// For the sweep. Spent tokens are kept for the grant's life, so the table
		// is mostly rows the sweep is not after; this holds only the rest. The
		// predicate must stay the sweep's own, or the index is silently unused
		// (`tests/integration/oauth-sweep-plan.test.ts`).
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

/**
 * An operation an agent asked for that a person must confirm (operations spec
 * §Agent modes). `decided_at` is set when it is claimed, so confirming twice
 * runs it once; `outcome` records how it ended.
 */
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
