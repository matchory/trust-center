import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import {
	and,
	eq,
	gt,
	inArray,
	isNotNull,
	isNull,
	lt,
	lte,
	ne,
	notExists,
	or,
	sql
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { recordEvent } from '../audit';
import { getConfig } from '../config';
import type { Db } from '../db';
import {
	oauthAssertionJti,
	oauthClient,
	oauthGrant,
	oauthToken,
	staffUser,
	type OAuthTokenKind
} from '../db/schema';
import type { Role } from '../ops/define';
import { consumeRateLimit, rateLimitKey } from '../ratelimit';
import {
	isPrincipalToken,
	recordPrincipalTokenRefusal,
	revokePrincipalToken,
	sweepPrincipalTokens,
	verifyPrincipalToken,
	type ServiceCaller
} from '../service-principals/tokens';
import { OAuthError } from './errors';
import { revokeGrant } from './grants';

/**
 * The three grants this server issues tokens for, written directly on
 * `node:crypto` (operations spec §Identity and OAuth; the library choice is
 * recorded in the spec's "Left to the builder"): an authorization code bound
 * to a PKCE challenge, a refresh, and the access token both produce.
 */

const ACCESS_TTL_MS = 15 * 60_000;
const CODE_TTL_MS = 60_000;
/** Bounded by the sign-in window anyway; this only lets an unused one lapse. */
const REFRESH_TTL_MS = 30 * 86_400_000;
/** Coarsened like every `last_used_at`: a write per call would be a write per tool call. */
const LAST_USED_GRANULARITY_MS = 5 * 60_000;
/**
 * How long a rotated refresh token may be presented again before it counts as
 * a replay. A client that refreshes twice at once (two tool calls finding the
 * access token expired together) sends the same token twice; without this,
 * the second one revoked the grant the first had just renewed.
 *
 * Within these seconds a spent token is issued **one** more token set, claimed
 * by a conditional update on `reissued_at`; any further re-presentation is
 * refused. Outside the window, reuse still ends the grant. Returning the
 * first refresh's own set instead would need it kept recoverably, and tokens
 * are stored only as digests.
 *
 * The extra set may go to a thief: one who presents a stolen token within
 * these seconds of the client, before it or after it, is issued a set of
 * their own, and neither party ever presents the spent token again. What
 * tells that from a client racing itself is what happens next. A client
 * handed two sets keeps one and never presents the other; two parties each
 * renew their own. So every refresh token records the one it was issued
 * from (`parent_id`), and renewing a token whose sibling has been renewed
 * too ends the grant (`siblingSpent`). The thief's exposure is what it is
 * without a grace period: until the second of the two renews, which for a
 * client in use is one access token's lifetime. The set is also audited as
 * `oauth_grant.refresh_reissued` when it is issued.
 *
 * A client that keeps both sets and renews with both (two processes that
 * raced, each holding its own answer) is not told from two parties and loses
 * the grant, as it lost it at once before there was a grace period.
 *
 * A re-presentation past the one extra set is refused without revoking. Three
 * refreshes at once from one client is a burst, not a theft, and ending the
 * grant would cut off the client holding the two sets that were issued; a
 * thief gains nothing from the refusal, and a replay after the window still
 * revokes. The refusal is recorded under a reason of its own
 * (`refresh_reused_in_grace`), so it is not read as the replay that revoked.
 *
 * Measured in Postgres, on both sides: `used_at` and the comparison are both
 * the database's `now()`, so replicas whose clocks disagree cannot stretch or
 * shrink the window.
 */
export const REFRESH_REUSE_GRACE_MS = 10_000;

/** How long past its expiry a spent assertion id is kept, against clock skew between replicas. */
const JTI_SWEEP_GRACE_MS = 5 * 60_000;

/** Whether a spent token was spent within the grace period, by the database's clock. */
const withinGrace = () =>
	sql`${oauthToken.usedAt} > now() - make_interval(secs => ${REFRESH_REUSE_GRACE_MS / 1000})`;

const PREFIX: Record<OAuthTokenKind, string> = { code: 'tcc_', access: 'tca_', refresh: 'tcr_' };

/** Where a request to the token or revocation endpoint came from, for its event. */
export interface TokenCaller {
	ip?: string;
	ua?: string;
}

export interface AccessTokenResponse {
	access_token: string;
	token_type: 'Bearer';
	expires_in: number;
}

export interface TokenSet extends AccessTokenResponse {
	refresh_token: string;
}

const digest = (token: string) => createHash('sha256').update(token).digest('hex');

async function issue(
	db: Db,
	input: {
		grantId: string;
		kind: OAuthTokenKind;
		ttlMs: number;
		now: Date;
		codeChallenge?: string;
		redirectUri?: string;
		parentId?: string;
	}
): Promise<string> {
	// Distinct prefixes from API clients' tokens, so a token in a log or a paste
	// says which kind it is, and one can never be mistaken for the other.
	const token = PREFIX[input.kind] + randomBytes(32).toString('base64url');
	await db.insert(oauthToken).values({
		grantId: input.grantId,
		kind: input.kind,
		tokenHash: digest(token),
		codeChallenge: input.codeChallenge,
		redirectUri: input.redirectUri,
		parentId: input.parentId,
		expiresAt: new Date(input.now.getTime() + input.ttlMs)
	});
	return token;
}

/**
 * An access token alone. An assertion exchange issues nothing else: a new
 * assertion costs its client nothing, so it has no use for a refresh token.
 */
export async function issueAccessToken(
	db: Db,
	grantId: string,
	now: Date
): Promise<AccessTokenResponse> {
	return {
		access_token: await issue(db, { grantId, kind: 'access', ttlMs: ACCESS_TTL_MS, now }),
		token_type: 'Bearer',
		expires_in: ACCESS_TTL_MS / 1000
	};
}

/**
 * An access token and a refresh token. `parentId` is the refresh token they
 * were issued for, recorded on the new refresh token; a code's have none.
 */
async function tokenSet(db: Db, grantId: string, now: Date, parentId?: string): Promise<TokenSet> {
	return {
		...(await issueAccessToken(db, grantId, now)),
		refresh_token: await issue(db, {
			grantId,
			kind: 'refresh',
			ttlMs: REFRESH_TTL_MS,
			now,
			parentId
		})
	};
}

/** A single-use code, valid for a minute, bound to the PKCE challenge and redirect. */
export async function issueCode(
	db: Db,
	input: { grantId: string; codeChallenge: string; redirectUri: string; now?: Date }
): Promise<string> {
	return issue(db, {
		grantId: input.grantId,
		kind: 'code',
		ttlMs: CODE_TTL_MS,
		now: input.now ?? new Date(),
		codeChallenge: input.codeChallenge,
		redirectUri: input.redirectUri
	});
}

/** The token row with its grant and the grant's client, if it is of `kind`. */
async function lookup(db: Db, token: string, kind: OAuthTokenKind) {
	const [row] = await db
		.select({
			id: oauthToken.id,
			grantId: oauthToken.grantId,
			parentId: oauthToken.parentId,
			codeChallenge: oauthToken.codeChallenge,
			redirectUri: oauthToken.redirectUri,
			expiresAt: oauthToken.expiresAt,
			usedAt: oauthToken.usedAt,
			withinGrace: sql<boolean>`coalesce(${withinGrace()}, false)`,
			staffId: oauthGrant.staffUserId,
			clientHost: oauthGrant.clientHost,
			resource: oauthGrant.resource,
			consentedRole: oauthGrant.consentedRole,
			revokedAt: oauthGrant.revokedAt,
			lastUsedAt: oauthGrant.lastUsedAt,
			clientIdUrl: oauthClient.clientIdUrl
		})
		.from(oauthToken)
		.innerJoin(oauthGrant, eq(oauthGrant.id, oauthToken.grantId))
		.innerJoin(oauthClient, eq(oauthClient.id, oauthGrant.clientId))
		.where(and(eq(oauthToken.tokenHash, digest(token)), eq(oauthToken.kind, kind)));
	return row ?? null;
}

/**
 * Marks a code or refresh token spent; false if somebody spent it first. The
 * database's clock, which the grace period is measured against.
 */
async function spend(db: Db, id: string): Promise<boolean> {
	const rows = await db
		.update(oauthToken)
		.set({ usedAt: sql`now()` })
		.where(and(eq(oauthToken.id, id), isNull(oauthToken.usedAt)))
		.returning({ id: oauthToken.id });
	return rows.length > 0;
}

/**
 * Claims a spent refresh token's one extra token set: only inside the grace
 * period, and only once, so of several re-presentations exactly one wins.
 */
async function reissue(db: Db, id: string): Promise<boolean> {
	const rows = await db
		.update(oauthToken)
		.set({ reissuedAt: sql`now()` })
		.where(and(eq(oauthToken.id, id), isNull(oauthToken.reissuedAt), withinGrace()))
		.returning({ id: oauthToken.id });
	return rows.length > 0;
}

/**
 * Whether another refresh token issued from the same one has been renewed.
 * Only a token presented twice inside the grace period has two children, so
 * this is false for every token of a grant that never used it.
 *
 * It reads spent rows only, which `sweepOAuthTokens` keeps for the grant's
 * life: a sibling that lapsed unused, kept or swept, is not counted.
 */
async function siblingSpent(db: Db, row: { id: string; parentId: string | null }) {
	if (!row.parentId) return false;
	const [sibling] = await db
		.select({ id: oauthToken.id })
		.from(oauthToken)
		.where(
			and(
				eq(oauthToken.parentId, row.parentId),
				ne(oauthToken.id, row.id),
				isNotNull(oauthToken.usedAt)
			)
		)
		.limit(1);
	return sibling !== undefined;
}

function pkceMatches(verifier: string, challenge: string | null): boolean {
	if (!challenge) return false;
	const computed = Buffer.from(createHash('sha256').update(verifier).digest('base64url'));
	const expected = Buffer.from(challenge);
	return computed.length === expected.length && timingSafeEqual(computed, expected);
}

export async function exchangeCode(
	db: Db,
	input: {
		code: string;
		codeVerifier: string;
		redirectUri: string;
		clientIdUrl: string;
		/** Optional (RFC 8707 §2.2): when absent, the code's own resource. */
		resource?: string;
		caller?: TokenCaller;
		now?: Date;
	}
): Promise<TokenSet> {
	const now = input.now ?? new Date();
	const row = await lookup(db, input.code, 'code');
	if (!row) throw new OAuthError('invalid_grant', 'unknown code');

	if (row.usedAt) {
		// A code presented twice was intercepted or replayed: whatever it
		// already bought must stop working (RFC 6749 §4.1.2).
		await revokeGrant(db, { grantId: row.grantId, byStaffId: null, reason: 'code_reused', now });
		throw new OAuthError('invalid_grant', 'code already used');
	}
	if (row.revokedAt) throw new OAuthError('invalid_grant', 'grant revoked');
	if (row.expiresAt <= now) throw new OAuthError('invalid_grant', 'code expired');
	if (row.clientIdUrl !== input.clientIdUrl) {
		throw new OAuthError('invalid_grant', 'code issued to another client');
	}
	if (row.redirectUri !== input.redirectUri) {
		throw new OAuthError('invalid_grant', 'redirect_uri differs from the authorization request');
	}
	if (input.resource !== undefined && row.resource !== input.resource) {
		throw new OAuthError('invalid_grant', 'resource differs from the authorization request');
	}
	if (!pkceMatches(input.codeVerifier, row.codeChallenge)) {
		throw new OAuthError('invalid_grant', 'code_verifier does not match');
	}
	// One transaction: a fault after the code is spent would otherwise leave the
	// client with a burnt code and no tokens, and its retry is a second
	// presentation of the code, which ends the grant.
	return db.transaction(async (tx) => {
		if (!(await spend(tx, row.id))) throw new OAuthError('invalid_grant', 'code already used');

		const tokens = await tokenSet(tx, row.grantId, now);
		await recordIssued(tx, 'oauth_grant.code_exchanged', row, input.caller);
		return tokens;
	});
}

/**
 * Why a person's agent may not be issued a token now, or null if it may. The
 * sign-in window: an agent outlives its person's last sign-in by this long, so
 * a demotion or removal at the IdP reaches it even without SCIM. One rule for
 * a refresh and an assertion exchange; each says it in its own words.
 */
export async function agentSignInRefusal(
	db: Db,
	staffId: string,
	now: Date,
	maxAgeDays: number
): Promise<SignInRefusal> {
	const [person] = await db
		.select({ lastLoginAt: staffUser.lastLoginAt, disabledAt: staffUser.disabledAt })
		.from(staffUser)
		.where(eq(staffUser.id, staffId));
	return signInRefusal(person, now, maxAgeDays);
}

export type SignInRefusal = 'disabled' | 'signin' | null;

/** The rule alone, for a caller that has already read the person's row. */
export function signInRefusal(
	person: { lastLoginAt: Date | null; disabledAt: Date | null } | undefined,
	now: Date,
	maxAgeDays: number
): SignInRefusal {
	if (!person || person.disabledAt) return 'disabled';
	if (
		!person.lastLoginAt ||
		now.getTime() - person.lastLoginAt.getTime() > maxAgeDays * 86_400_000
	) {
		return 'signin';
	}
	return null;
}

export async function refresh(
	db: Db,
	input: {
		refreshToken: string;
		clientIdUrl: string;
		/** Optional (RFC 8707 §2.2): when absent, the grant's own resource. */
		resource?: string;
		agentSignInMaxAgeDays?: number;
		caller?: TokenCaller;
		now?: Date;
	}
): Promise<TokenSet> {
	const now = input.now ?? new Date();
	const row = await lookup(db, input.refreshToken, 'refresh');
	if (!row) throw new OAuthError('invalid_grant', 'unknown refresh token');

	// A token presented again after it was rotated means two parties hold the
	// grant's tokens; ending the grant is the only safe answer (spec §Identity
	// and OAuth: reuse of a rotated refresh token revokes the whole grant).
	const replayed = async () => {
		await revokeGrant(db, {
			grantId: row.grantId,
			byStaffId: null,
			reason: 'refresh_reused',
			now
		});
		return new OAuthError('invalid_grant', 'refresh token already used');
	};
	if (row.usedAt && !row.withinGrace) throw await replayed();
	// The same conclusion from the other direction: this token is one of two
	// sets issued for one refresh token, and the other has been renewed.
	const forked = async () => {
		await revokeGrant(db, {
			grantId: row.grantId,
			byStaffId: null,
			reason: 'refresh_reused',
			now
		});
		return new OAuthError('invalid_grant', 'a refresh token issued alongside this one was used');
	};

	// Every refusal that is not a replay leaves the token unspent, so the same
	// token works once the reason is gone: a person past the sign-in window
	// reconnects with one sign-in, and a request naming another client or
	// resource cannot burn the real client's token.
	if (row.revokedAt) throw new OAuthError('invalid_grant', 'grant revoked');
	if (row.expiresAt <= now) {
		// A lapsed token cannot be renewed, so it would never reach the check
		// below. Whoever presents it still holds the second of two sets, and if
		// the first was renewed, somebody else has been using the grant since.
		if (!row.usedAt && (await siblingSpent(db, row))) throw await forked();
		throw new OAuthError('invalid_grant', 'refresh token expired');
	}
	if (row.clientIdUrl !== input.clientIdUrl) {
		throw new OAuthError('invalid_grant', 'refresh token issued to another client');
	}
	if (input.resource !== undefined && row.resource !== input.resource) {
		throw new OAuthError('invalid_grant', 'resource differs from the grant');
	}

	const refusal = await agentSignInRefusal(
		db,
		row.staffId,
		now,
		input.agentSignInMaxAgeDays ?? getConfig().mcp.agentSignInMaxAgeDays
	);
	if (refusal === 'disabled') throw new OAuthError('invalid_grant', 'person disabled');
	if (refusal === 'signin') {
		throw new OAuthError('invalid_grant', 'sign in again to reconnect this agent');
	}

	// Spent last, by a conditional update, in one transaction with the new
	// tokens and their event, for the reason `exchangeCode` gives. One that
	// finds the token already spent is a refresh racing this one, or one moments
	// ago: it gets the token's one extra set if nobody has claimed it yet, and is
	// refused otherwise.
	const tokens = row.usedAt
		? null
		: await db.transaction(async (tx) => {
				// The token this one was issued from is the lock its sibling takes
				// too. Without it, both renewed in the same instant would each read
				// the other as unspent, the spend not yet committed, and both would
				// be served. Under it the second waits for the first to commit and
				// then sees it. `no key update`, as a row lock that changes no key.
				if (row.parentId) {
					await tx
						.select({ id: oauthToken.id })
						.from(oauthToken)
						.where(eq(oauthToken.id, row.parentId))
						.for('no key update');
					if (await siblingSpent(tx, row)) return 'forked' as const;
				}
				if (!(await spend(tx, row.id))) return null;
				const issued = await tokenSet(tx, row.grantId, now, row.id);
				await recordIssued(tx, 'oauth_grant.token_refreshed', row, input.caller);
				return issued;
			});
	// Revoked once that transaction is over: thrown inside it, the revocation
	// would have to commit in a transaction that is being rolled back.
	if (tokens === 'forked') throw await forked();
	if (tokens) return tokens;

	// The extra set is recorded with the claim and the issue, in one
	// transaction. If a thief's replay won it, the grant has two live refresh
	// chains until both have been renewed once (`siblingSpent`); until then this
	// row is the only trace of that, so it must exist exactly when the set does.
	// The actor is the system, as for a revocation on reuse: nothing here says
	// whether the real client or somebody else presented the token. Where it
	// was presented from is what an auditor has to tell them apart.
	const extra = await db.transaction(async (tx) => {
		if (!(await reissue(tx, row.id))) return null;
		await recordEvent(tx, {
			action: 'oauth_grant.refresh_reissued',
			actor: { type: 'system', id: null },
			subjectType: 'oauth_grant',
			subjectId: row.grantId,
			ip: input.caller?.ip,
			ua: input.caller?.ua,
			meta: { clientHost: row.clientHost }
		});
		return tokenSet(tx, row.grantId, now, row.id);
	});
	if (extra) return extra;

	// No set: either the one extra set is taken, or the grace period ended
	// between the read at the top and the claim. The database's clock says
	// which, as it decided the claim. Past the period this is the replay it
	// would have been read as a moment later, and ends the grant the same way.
	const [spent] = await db
		.select({ withinGrace: sql<boolean>`coalesce(${withinGrace()}, false)` })
		.from(oauthToken)
		.where(eq(oauthToken.id, row.id));
	if (!spent?.withinGrace) throw await replayed();
	throw new OAuthError('invalid_grant', 'refresh token already used twice');
}

/**
 * Deletes the token rows that can no longer matter, hourly with the session
 * cleanup:
 *
 * - any token of a revoked grant: every one is refused for the revocation, so
 *   reuse detection has nothing left to protect;
 * - an expired token that was never spent (every access token, and a code or
 *   refresh token nobody exchanged): nothing descends from it, so it can only
 *   ever be refused.
 *
 * A spent code or refresh token of a live grant is kept however long ago it
 * expired. Each refresh issues a fresh 30-day token, so a chain rotated from a
 * stolen token can outlive any fixed retention; while the grant lives, the
 * real client presenting its old spent token must still read as a replay and
 * end the grant, not as an unknown token. The rows go when the grant is
 * revoked.
 *
 * One kind of unspent token is kept past its expiry: the second of two sets
 * issued for one refresh token (see `REFRESH_REUSE_GRACE_MS`), while the first
 * has been renewed or still can be. If a thief renewed the first, the client
 * coming back after its own has lapsed must still end the grant, and a row
 * that was swept would read as an unknown token and end nothing. A client
 * that dropped the set never presents it, so keeping it costs a row. Once
 * both have lapsed unused, neither can give anything away and both go.
 *
 * The grant rows stay: `audit_event.actor_grant_id` names them for good.
 */
export async function sweepOAuthTokens(db: Db, now: Date = new Date()): Promise<void> {
	// Two statements, so that each is served by an index and neither reads the
	// spent rows the table is mostly made of: as one, joined by OR, they were a
	// scan of the whole table every hour.
	const sibling = alias(oauthToken, 'sibling');
	await db.delete(oauthToken).where(
		and(
			isNull(oauthToken.usedAt),
			lte(oauthToken.expiresAt, now),
			notExists(
				db
					.select({ id: sibling.id })
					.from(sibling)
					.where(
						and(
							eq(sibling.parentId, oauthToken.parentId),
							ne(sibling.id, oauthToken.id),
							or(isNotNull(sibling.usedAt), gt(sibling.expiresAt, now))
						)
					)
			)
		)
	);
	await db
		.delete(oauthToken)
		.where(
			inArray(
				oauthToken.grantId,
				db.select({ id: oauthGrant.id }).from(oauthGrant).where(isNotNull(oauthGrant.revokedAt))
			)
		);
	// A spent assertion id past its assertion's expiry: the assertion is refused
	// as expired before its id is looked at, so the row protects nothing. Five
	// minutes late, because "expired" is this replica's clock and the replica
	// checking the assertion may run behind it: swept on time here, the id
	// would be free again there while its assertion still verified.
	await db
		.delete(oauthAssertionJti)
		.where(lt(oauthAssertionJti.expiresAt, new Date(now.getTime() - JTI_SWEEP_GRACE_MS)));
	// A service principal's lapsed tokens, which have no refresh chain to keep.
	await sweepPrincipalTokens(db, now);
}

/** A person's agent, through the grant it was given. */
export interface GrantCaller {
	kind: 'grant';
	staffId: string;
	grantId: string;
	clientHost: string;
	consentedRole: Role;
}

export type { ServiceCaller };

/**
 * Who a bearer token acts for, at `resource`: a person's agent and the most
 * its person consented to, or a service principal. The person's role is not
 * here: the operation runner reads it from `staff_user` on every call.
 *
 * The prefix picks the one table a token is looked up in: a `tct_` token is a
 * principal's and is never read against `oauth_token`, and no other token is
 * read against `service_principal_token`.
 */
export async function verifyAccessToken(
	db: Db,
	token: string,
	resource: string,
	opts: { now?: Date } = {}
): Promise<GrantCaller | ServiceCaller> {
	const now = opts.now ?? new Date();
	if (isPrincipalToken(token)) return verifyPrincipalToken(db, token, resource, now);
	const row = await lookup(db, token, 'access');
	// One answer for the client, `invalid_token`; the descriptions are for the
	// record of the refusal (`recordTokenRefusal`), and are never sent.
	if (!row) throw new OAuthError('invalid_token', 'unknown access token');
	if (row.revokedAt) throw new OAuthError('invalid_token', 'grant revoked');
	if (row.expiresAt <= now) throw new OAuthError('invalid_token', 'access token expired');
	if (row.resource !== resource) {
		throw new OAuthError('invalid_token', 'resource differs from the grant');
	}

	await db
		.update(oauthGrant)
		.set({ lastUsedAt: now })
		.where(
			and(
				eq(oauthGrant.id, row.grantId),
				or(
					isNull(oauthGrant.lastUsedAt),
					lt(oauthGrant.lastUsedAt, new Date(now.getTime() - LAST_USED_GRANULARITY_MS))
				)
			)
		);

	return {
		kind: 'grant',
		staffId: row.staffId,
		grantId: row.grantId,
		clientHost: row.clientHost,
		consentedRole: row.consentedRole as Role
	};
}

/**
 * RFC 7009: the grant a token of any kind belongs to ends, recorded as the
 * person's act through their client, from the address that asked. Unknown
 * tokens change nothing. A service principal's token ends alone
 * (`revokePrincipalToken`).
 */
export async function revokeByToken(db: Db, token: string, caller?: TokenCaller): Promise<void> {
	if (isPrincipalToken(token)) return revokePrincipalToken(db, token, caller);
	const [row] = await db
		.select({ grantId: oauthToken.grantId, staffId: oauthGrant.staffUserId })
		.from(oauthToken)
		.innerJoin(oauthGrant, eq(oauthGrant.id, oauthToken.grantId))
		.where(eq(oauthToken.tokenHash, digest(token)));
	if (row) {
		// Always through the agent, whatever is known of where it asked from:
		// only a client holding the grant's token reaches this.
		await revokeGrant(db, {
			grantId: row.grantId,
			byStaffId: row.staffId,
			throughAgent: caller ?? {}
		});
	}
}

/**
 * Tokens issued, in the transaction that issued them. The actor is the person
 * through their agent, as for everything the agent does with what it is given
 * here. No token, code or verifier is written: the grant says which connection.
 */
async function recordIssued(
	db: Db,
	action: 'oauth_grant.code_exchanged' | 'oauth_grant.token_refreshed',
	row: { grantId: string; staffId: string; clientHost: string },
	caller: TokenCaller = {}
): Promise<void> {
	await recordEvent(db, {
		action,
		actor: {
			type: 'staff',
			id: row.staffId,
			via: { grantId: row.grantId, clientHost: row.clientHost }
		},
		subjectType: 'oauth_grant',
		subjectId: row.grantId,
		ip: caller.ip,
		ua: caller.ua,
		meta: { clientHost: row.clientHost }
	});
}

/**
 * The refusals above as the codes an auditor reads, keyed by what each says to
 * the client. A refusal not listed is recorded under its OAuth error code.
 */
const REFUSAL_REASONS: Record<string, string> = {
	'code already used': 'code_reused',
	'refresh token already used': 'refresh_reused',
	'a refresh token issued alongside this one was used': 'refresh_reused',
	'refresh token already used twice': 'refresh_reused_in_grace',
	'grant revoked': 'grant_revoked',
	'code expired': 'code_expired',
	'refresh token expired': 'refresh_expired',
	'code issued to another client': 'wrong_client',
	'refresh token issued to another client': 'wrong_client',
	'redirect_uri differs from the authorization request': 'wrong_redirect',
	'resource differs from the authorization request': 'wrong_resource',
	'resource differs from the grant': 'wrong_resource',
	'code_verifier does not match': 'wrong_verifier',
	'person disabled': 'person_disabled',
	'sign in again to reconnect this agent': 'sign_in_lapsed'
};

/** Refusals recorded for one grant in an hour; see `recordTokenRefusal`. */
const REFUSALS_RECORDED_PER_HOUR = 5;

const REFUSAL_ACTION = {
	code: 'oauth_grant.code_exchange_refused',
	refresh: 'oauth_grant.refresh_refused',
	access: 'oauth_grant.access_token_refused'
} as const;

/**
 * Records a refused exchange or renewal, for the token endpoint to call with
 * the refusal it is about to answer, or a refused bearer token, for `/mcp`
 * and `/api/v2` to call. The server is the actor: it refused, and whoever
 * asked is known only by the address in the event.
 *
 * Only for a code or token this server issued, and a few per grant per hour.
 * The endpoints are unauthenticated and the log is never pruned, so a caller
 * with nothing, or a client retrying a refusal it will always get, must not
 * be able to write to it without end. A bearer token's refusals draw on a
 * budget of their own, so a client retrying with a revoked grant's token
 * cannot use up the record of a refused renewal.
 *
 * An expired access token is not recorded at all: a client calls with one
 * before renewing it every quarter of an hour in ordinary use, and the record
 * is for what an auditor should look at.
 */
export async function recordTokenRefusal(
	db: Db,
	input: {
		kind: 'code' | 'refresh' | 'access';
		token: string;
		cause: OAuthError;
		caller?: TokenCaller;
	}
): Promise<void> {
	if (isPrincipalToken(input.token)) {
		// Only ever an access token, and recorded against its principal.
		if (input.kind === 'access') await recordPrincipalTokenRefusal(db, input);
		return;
	}
	if (input.kind === 'access' && input.cause.description === 'access token expired') return;
	const row = await lookup(db, input.token, input.kind);
	if (!row) return;

	const budget = await consumeRateLimit(db, {
		key: rateLimitKey(
			input.kind === 'access' ? 'oauth-refusal:access' : 'oauth-refusal:grant',
			row.grantId
		),
		limit: REFUSALS_RECORDED_PER_HOUR,
		windowSeconds: 3600
	});
	if (!budget.allowed) return;

	await recordEvent(db, {
		action: REFUSAL_ACTION[input.kind],
		actor: { type: 'system', id: null },
		subjectType: 'oauth_grant',
		subjectId: row.grantId,
		ip: input.caller?.ip,
		ua: input.caller?.ua,
		meta: {
			clientHost: row.clientHost,
			reason: REFUSAL_REASONS[input.cause.description] ?? input.cause.code
		}
	});
}
