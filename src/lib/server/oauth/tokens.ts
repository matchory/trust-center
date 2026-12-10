import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { and, eq, inArray, isNotNull, isNull, lt, lte, or } from 'drizzle-orm';
import { getConfig } from '../config';
import type { Db } from '../db';
import { oauthClient, oauthGrant, oauthToken, staffUser, type OAuthTokenKind } from '../db/schema';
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
/** As API tokens coarsen `last_used_at`: a write per call would be a write per tool call. */
const LAST_USED_GRANULARITY_MS = 5 * 60_000;
/**
 * How long a rotated refresh token may be presented again before it counts as
 * a replay. A client that refreshes twice at once (two tool calls finding the
 * access token expired together) sends the same token twice; without this,
 * the second one revoked the grant the first had just renewed.
 *
 * The trade-off: within these seconds a re-presented token is issued a token
 * set of its own, so a thief who replays a stolen token right after the client
 * rotated it gets a working set and the grant is not revoked. Outside them,
 * reuse still ends the grant. Returning the first refresh's own token set
 * instead would need it kept recoverably, and tokens are stored only as
 * digests; a few seconds of tolerance is the smaller exposure.
 */
export const REFRESH_REUSE_GRACE_MS = 10_000;

const PREFIX: Record<OAuthTokenKind, string> = { code: 'tcc_', access: 'tca_', refresh: 'tcr_' };

export interface TokenSet {
	access_token: string;
	token_type: 'Bearer';
	expires_in: number;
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
	}
): Promise<string> {
	// Distinct prefixes from `/api/v1` tokens, so a token in a log or a paste
	// says which kind it is, and one can never be mistaken for the other.
	const token = PREFIX[input.kind] + randomBytes(32).toString('base64url');
	await db.insert(oauthToken).values({
		grantId: input.grantId,
		kind: input.kind,
		tokenHash: digest(token),
		codeChallenge: input.codeChallenge,
		redirectUri: input.redirectUri,
		expiresAt: new Date(input.now.getTime() + input.ttlMs)
	});
	return token;
}

async function tokenSet(db: Db, grantId: string, now: Date): Promise<TokenSet> {
	return {
		access_token: await issue(db, { grantId, kind: 'access', ttlMs: ACCESS_TTL_MS, now }),
		token_type: 'Bearer',
		expires_in: ACCESS_TTL_MS / 1000,
		refresh_token: await issue(db, { grantId, kind: 'refresh', ttlMs: REFRESH_TTL_MS, now })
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
			codeChallenge: oauthToken.codeChallenge,
			redirectUri: oauthToken.redirectUri,
			expiresAt: oauthToken.expiresAt,
			usedAt: oauthToken.usedAt,
			staffId: oauthGrant.staffUserId,
			clientHost: oauthGrant.clientHost,
			resource: oauthGrant.resource,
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

/** Marks a code or refresh token spent; false if somebody spent it first. */
async function spend(db: Db, id: string, now: Date): Promise<boolean> {
	const rows = await db
		.update(oauthToken)
		.set({ usedAt: now })
		.where(and(eq(oauthToken.id, id), isNull(oauthToken.usedAt)))
		.returning({ id: oauthToken.id });
	return rows.length > 0;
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
	if (!(await spend(db, row.id, now))) throw new OAuthError('invalid_grant', 'code already used');

	return tokenSet(db, row.grantId, now);
}

export async function refresh(
	db: Db,
	input: {
		refreshToken: string;
		clientIdUrl: string;
		/** Optional (RFC 8707 §2.2): when absent, the grant's own resource. */
		resource?: string;
		agentSignInMaxAgeDays?: number;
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
	if (row.usedAt && now.getTime() - row.usedAt.getTime() > REFRESH_REUSE_GRACE_MS) {
		throw await replayed();
	}

	// Every refusal that is not a replay leaves the token unspent, so the same
	// token works once the reason is gone: a person past the sign-in window
	// reconnects with one sign-in, and a request naming another client or
	// resource cannot burn the real client's token.
	if (row.revokedAt) throw new OAuthError('invalid_grant', 'grant revoked');
	if (row.expiresAt <= now) throw new OAuthError('invalid_grant', 'refresh token expired');
	if (row.clientIdUrl !== input.clientIdUrl) {
		throw new OAuthError('invalid_grant', 'refresh token issued to another client');
	}
	if (input.resource !== undefined && row.resource !== input.resource) {
		throw new OAuthError('invalid_grant', 'resource differs from the grant');
	}

	// The sign-in window: an agent outlives its person's last sign-in by this
	// long, so a demotion or removal at the IdP reaches it even without SCIM.
	const maxAgeDays = input.agentSignInMaxAgeDays ?? getConfig().mcp.agentSignInMaxAgeDays;
	const [person] = await db
		.select({ lastLoginAt: staffUser.lastLoginAt, disabledAt: staffUser.disabledAt })
		.from(staffUser)
		.where(eq(staffUser.id, row.staffId));
	if (!person || person.disabledAt) throw new OAuthError('invalid_grant', 'person disabled');
	if (
		!person.lastLoginAt ||
		now.getTime() - person.lastLoginAt.getTime() > maxAgeDays * 86_400_000
	) {
		throw new OAuthError('invalid_grant', 'sign in again to reconnect this agent');
	}

	// Spent last, by a conditional update. One that finds it already spent is a
	// refresh racing this one, or one moments ago: inside the grace period by
	// the check above, so it is answered too rather than ending the grant.
	await spend(db, row.id, now);

	return tokenSet(db, row.grantId, now);
}

/**
 * Deletes the token rows that can no longer matter, hourly with the session
 * cleanup:
 *
 * - an access token once expired: nothing reads it again except to refuse it;
 * - any token of a revoked grant: every one is refused for the revocation, so
 *   reuse detection has nothing left to protect;
 * - a code or refresh token expired longer ago than a refresh token lives.
 *   Spent, it is kept so a replay is still recognised and ends the grant; but
 *   everything it was exchanged for was issued before it expired and lives at
 *   most `REFRESH_TTL_MS`, so by then all of that has lapsed too. A replay
 *   after that reads as an unknown token, which is refused just the same.
 *
 * The grant rows stay: `audit_event.actor_grant_id` names them for good.
 */
export async function sweepOAuthTokens(db: Db, now: Date = new Date()): Promise<void> {
	await db
		.delete(oauthToken)
		.where(
			or(
				and(eq(oauthToken.kind, 'access'), lte(oauthToken.expiresAt, now)),
				lt(oauthToken.expiresAt, new Date(now.getTime() - REFRESH_TTL_MS)),
				inArray(
					oauthToken.grantId,
					db.select({ id: oauthGrant.id }).from(oauthGrant).where(isNotNull(oauthGrant.revokedAt))
				)
			)
		);
}

/**
 * Who a bearer token acts for, at `resource`. The role is not here: the
 * operation runner reads it from `staff_user` on every call.
 */
export async function verifyAccessToken(
	db: Db,
	token: string,
	resource: string,
	opts: { now?: Date } = {}
): Promise<{ staffId: string; grantId: string; clientHost: string }> {
	const now = opts.now ?? new Date();
	const row = await lookup(db, token, 'access');
	if (!row || row.revokedAt || row.expiresAt <= now || row.resource !== resource) {
		throw new OAuthError('invalid_token', 'the access token is not valid here');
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

	return { staffId: row.staffId, grantId: row.grantId, clientHost: row.clientHost };
}

/**
 * RFC 7009: the grant a token of any kind belongs to ends, recorded as the
 * person's act through their client. Unknown tokens change nothing.
 */
export async function revokeByToken(db: Db, token: string): Promise<void> {
	const [row] = await db
		.select({ grantId: oauthToken.grantId, staffId: oauthGrant.staffUserId })
		.from(oauthToken)
		.innerJoin(oauthGrant, eq(oauthGrant.id, oauthToken.grantId))
		.where(eq(oauthToken.tokenHash, digest(token)));
	if (row) await revokeGrant(db, { grantId: row.grantId, byStaffId: row.staffId });
}
