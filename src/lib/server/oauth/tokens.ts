import { createHash } from 'node:crypto';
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
import type { AuditReason } from '../../admin/audit-subject';
import { recordEvent } from '../audit';
import { getConfig } from '../config';
import {
	CLIENT_SECRET_PREFIX,
	newSecret,
	safeEqual,
	SCIM_SECRET_PREFIX,
	tokenDigest
} from '../crypto/token';
import type { Db } from '../db';
import {
	oauthAssertionJti,
	oauthClient,
	oauthGrant,
	oauthRegisteredClient,
	oauthToken,
	staffUser,
	type OAuthTokenKind
} from '../db/schema';
import type { Role } from '../ops/define';
import { consumeRateLimit, rateLimitKey } from '../ratelimit';
import {
	isPrincipalToken,
	revokePrincipalToken,
	sweepPrincipalTokens
} from '../service-principals/tokens';
import { OAuthError } from './errors';
import { revokeGrant } from './grants';

const ACCESS_TTL_MS = 15 * 60_000;
const CODE_TTL_MS = 60_000;
const REFRESH_TTL_MS = 30 * 86_400_000;
const LAST_USED_GRANULARITY_MS = 5 * 60_000;
// A client racing itself presents one refresh token twice, so a spent one buys one more set here;
// both sets renewed means two parties, and ends the grant.
export const REFRESH_REUSE_GRACE_MS = 10_000;

const JTI_SWEEP_GRACE_MS = 5 * 60_000;

const withinGrace = () =>
	sql`${oauthToken.usedAt} > now() - make_interval(secs => ${REFRESH_REUSE_GRACE_MS / 1000})`;

const PREFIX: Record<OAuthTokenKind, string> = { code: 'tcc_', access: 'tca_', refresh: 'tcr_' };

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
	const token = newSecret(PREFIX[input.kind]);
	await db.insert(oauthToken).values({
		grantId: input.grantId,
		kind: input.kind,
		tokenHash: tokenDigest(token),
		codeChallenge: input.codeChallenge,
		redirectUri: input.redirectUri,
		parentId: input.parentId,
		expiresAt: new Date(input.now.getTime() + input.ttlMs)
	});
	return token;
}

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

export async function issueCode(
	db: Db,
	input: { grantId: string; codeChallenge: string | null; redirectUri: string; now?: Date }
): Promise<string> {
	return issue(db, {
		grantId: input.grantId,
		kind: 'code',
		ttlMs: CODE_TTL_MS,
		now: input.now ?? new Date(),
		codeChallenge: input.codeChallenge ?? undefined,
		redirectUri: input.redirectUri
	});
}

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
			clientIdUrl: oauthClient.clientIdUrl,
			registered: sql<boolean>`${oauthRegisteredClient.id} is not null`
		})
		.from(oauthToken)
		.innerJoin(oauthGrant, eq(oauthGrant.id, oauthToken.grantId))
		.innerJoin(oauthClient, eq(oauthClient.id, oauthGrant.clientId))
		.leftJoin(oauthRegisteredClient, eq(oauthRegisteredClient.clientId, oauthClient.id))
		.where(and(eq(oauthToken.tokenHash, tokenDigest(token)), eq(oauthToken.kind, kind)));
	return row ?? null;
}

/** The database's clock on both sides of the grace period, so replicas cannot stretch it. */
async function spend(db: Db, id: string): Promise<boolean> {
	const rows = await db
		.update(oauthToken)
		.set({ usedAt: sql`now()` })
		.where(and(eq(oauthToken.id, id), isNull(oauthToken.usedAt)))
		.returning({ id: oauthToken.id });
	return rows.length > 0;
}

async function reissue(db: Db, id: string): Promise<boolean> {
	const rows = await db
		.update(oauthToken)
		.set({ reissuedAt: sql`now()` })
		.where(and(eq(oauthToken.id, id), isNull(oauthToken.reissuedAt), withinGrace()))
		.returning({ id: oauthToken.id });
	return rows.length > 0;
}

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
	return safeEqual(createHash('sha256').update(verifier).digest('base64url'), challenge);
}

export async function exchangeCode(
	db: Db,
	input: {
		code: string;
		codeVerifier: string | null;
		redirectUri: string;
		clientIdUrl: string;
		/** The client proved a registered client's secret on this request. */
		secretChecked?: boolean;
		resource?: string;
		caller?: TokenCaller;
		now?: Date;
	}
): Promise<TokenSet> {
	const now = input.now ?? new Date();
	const row = await lookup(db, input.code, 'code');
	if (!row) throw new OAuthError('invalid_grant', 'unknown code');

	// First, or a spent code would end the grant for someone without the secret.
	if (row.clientIdUrl !== input.clientIdUrl) {
		throw new OAuthError('invalid_grant', 'code issued to another client');
	}
	if (row.registered && !input.secretChecked) {
		throw new OAuthError('invalid_client', 'this client authenticates with its secret');
	}

	if (row.usedAt) {
		await revokeGrant(db, { grantId: row.grantId, byStaffId: null, reason: 'code_reused', now });
		throw new OAuthError('invalid_grant', 'code already used');
	}
	if (row.revokedAt) throw new OAuthError('invalid_grant', 'grant revoked');
	if (row.expiresAt <= now) throw new OAuthError('invalid_grant', 'code expired');
	if (row.redirectUri !== input.redirectUri) {
		throw new OAuthError('invalid_grant', 'redirect_uri differs from the authorization request');
	}
	if (input.resource !== undefined && row.resource !== input.resource) {
		throw new OAuthError('invalid_grant', 'resource differs from the authorization request');
	}
	// Only a registered client's code can lack a challenge, and its secret was checked above.
	const verified =
		row.codeChallenge === null
			? row.registered && input.codeVerifier === null
			: input.codeVerifier !== null && pkceMatches(input.codeVerifier, row.codeChallenge);
	if (!verified) throw new OAuthError('invalid_grant', 'code_verifier does not match');
	// One transaction: a fault after the spend would make the client's retry a replay, which ends the
	// grant.
	return db.transaction(async (tx) => {
		if (!(await spend(tx, row.id))) throw new OAuthError('invalid_grant', 'code already used');

		const tokens = await tokenSet(tx, row.grantId, now);
		await recordIssued(tx, 'oauth_grant.code_exchanged', row, input.caller);
		return tokens;
	});
}

/** The sign-in window lets a removal at the IdP reach the agent even without SCIM. */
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
		secretChecked?: boolean;
		resource?: string;
		agentSignInMaxAgeDays?: number;
		caller?: TokenCaller;
		now?: Date;
	}
): Promise<TokenSet> {
	const now = input.now ?? new Date();
	const row = await lookup(db, input.refreshToken, 'refresh');
	if (!row) throw new OAuthError('invalid_grant', 'unknown refresh token');

	// First, or a spent token would end the grant for someone without the secret.
	if (row.clientIdUrl !== input.clientIdUrl) {
		throw new OAuthError('invalid_grant', 'refresh token issued to another client');
	}
	if (row.registered && !input.secretChecked) {
		throw new OAuthError('invalid_client', 'this client authenticates with its secret');
	}

	// A rotated token presented again means two parties hold the grant's tokens.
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
	const forked = async () => {
		await revokeGrant(db, {
			grantId: row.grantId,
			byStaffId: null,
			reason: 'refresh_reused',
			now
		});
		return new OAuthError('invalid_grant', 'a refresh token issued alongside this one was used');
	};

	// These refusals leave the token unspent, so another client cannot burn it.
	if (row.revokedAt) throw new OAuthError('invalid_grant', 'grant revoked');
	if (row.expiresAt <= now) {
		// A lapsed token never reaches the check below, but a renewed sibling still means a second
		// party.
		if (!row.usedAt && (await siblingSpent(db, row))) throw await forked();
		throw new OAuthError('invalid_grant', 'refresh token expired');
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

	const tokens = row.usedAt
		? null
		: await db.transaction(async (tx) => {
				// The lock the sibling takes too; without it, both renewed at once would each read the
				// other as unspent.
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
	// Outside that transaction, whose rollback would undo the revocation.
	if (tokens === 'forked') throw await forked();
	if (tokens) return tokens;

	// If a thief's replay won the extra set, this event is the only trace, so both commit together.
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

	// The grace period may have ended between the read at the top and the claim.
	const [spent] = await db
		.select({ withinGrace: sql<boolean>`coalesce(${withinGrace()}, false)` })
		.from(oauthToken)
		.where(eq(oauthToken.id, row.id));
	if (!spent?.withinGrace) throw await replayed();
	throw new OAuthError('invalid_grant', 'refresh token already used twice');
}

// Spent tokens of a live grant are kept however old: a replay must end the grant, not read as
// unknown. So is an unspent sibling of a set that was or can be renewed.
export async function sweepOAuthTokens(db: Db, now: Date = new Date()): Promise<void> {
	// Two statements so each uses an index; joined by OR they scan the whole table.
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
	// Swept late: a replica whose clock runs behind may still accept the assertion.
	await db
		.delete(oauthAssertionJti)
		.where(lt(oauthAssertionJti.expiresAt, new Date(now.getTime() - JTI_SWEEP_GRACE_MS)));
	await sweepPrincipalTokens(db, now);
}

export interface GrantCaller {
	kind: 'grant';
	staffId: string;
	grantId: string;
	clientHost: string;
	consentedRole: Role;
}

/** The person's role is not here: the operation runner reads it fresh on every call. */
export async function verifyAccessToken(
	db: Db,
	token: string,
	resource: string,
	opts: { now?: Date } = {}
): Promise<GrantCaller> {
	const now = opts.now ?? new Date();
	const row = await lookup(db, token, 'access');
	// Descriptions are only for the recorded refusal; the client is told `invalid_token`.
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

/** `provenClientId`: the registered client whose secret this request proved. */
export async function revokeByToken(
	db: Db,
	token: string,
	caller?: TokenCaller,
	provenClientId: string | null = null
): Promise<void> {
	if (isPrincipalToken(token)) return revokePrincipalToken(db, token, caller);
	// By prefix alone, so the answer does not say whether the secret exists.
	if (token.startsWith(CLIENT_SECRET_PREFIX) || token.startsWith(SCIM_SECRET_PREFIX)) {
		throw new OAuthError(
			'unsupported_token_type',
			'this secret is no token; an administrator revokes it in the console'
		);
	}
	const [row] = await db
		.select({
			grantId: oauthToken.grantId,
			staffId: oauthGrant.staffUserId,
			clientIdUrl: oauthClient.clientIdUrl,
			registered: sql<boolean>`${oauthRegisteredClient.id} is not null`
		})
		.from(oauthToken)
		.innerJoin(oauthGrant, eq(oauthGrant.id, oauthToken.grantId))
		.innerJoin(oauthClient, eq(oauthClient.id, oauthGrant.clientId))
		.leftJoin(oauthRegisteredClient, eq(oauthRegisteredClient.clientId, oauthClient.id))
		.where(eq(oauthToken.tokenHash, tokenDigest(token)));
	if (row) {
		if (row.registered && row.clientIdUrl !== provenClientId) {
			throw new OAuthError('invalid_client', 'this client authenticates with its secret');
		}
		await revokeGrant(db, {
			grantId: row.grantId,
			byStaffId: row.staffId,
			throughAgent: caller ?? {}
		});
	}
}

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

const REFUSAL_REASONS: Record<string, AuditReason> = {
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

const REFUSALS_RECORDED_PER_HOUR = 5;

const REFUSAL_ACTION = {
	code: 'oauth_grant.code_exchange_refused',
	refresh: 'oauth_grant.refresh_refused',
	access: 'oauth_grant.access_token_refused'
} as const;

// Bounded: callers are unauthenticated and the log is never pruned. Access tokens have their own
// budget, so they cannot use up the record of a refused renewal.
export async function recordTokenRefusal(
	db: Db,
	input: {
		kind: 'code' | 'refresh' | 'access';
		token: string;
		cause: OAuthError;
		caller?: TokenCaller;
	}
): Promise<void> {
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
