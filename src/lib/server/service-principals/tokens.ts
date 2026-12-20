import { randomBytes } from 'node:crypto';
import { and, eq, isNull, lt, lte, or } from 'drizzle-orm';
import { isScope, SCOPES, type Scope } from '../../scopes';
import { recordEvent } from '../audit';
import type { Db } from '../db';
import { servicePrincipal, servicePrincipalCredential, servicePrincipalToken } from '../db/schema';
import { OAuthError } from '../oauth/errors';
import type { AccessTokenResponse, TokenCaller } from '../oauth/tokens';
import { consumeRateLimit, rateLimitKey } from '../ratelimit';
import { tokenDigest } from '../api/token-format';
import { BEARER_SECRET_PREFIX, liveCredential } from './store';

/**
 * A service principal's access token (S1b): `tct_…`, fifteen minutes, no
 * refresh token, as a client holding its credential can always ask again. Its
 * own table, so `oauth_token` and every query on it stay as they are, and its
 * own prefix, so `verifyAccessToken` knows which table to read without trying
 * both.
 */
export const PRINCIPAL_TOKEN_PREFIX = 'tct_';

const ACCESS_TTL_MS = 15 * 60_000;
/** As a grant's `last_used_at`: a write per call would be a write per API call. */
const LAST_USED_GRANULARITY_MS = 5 * 60_000;
/** Refusals recorded for one principal in an hour, as `recordTokenRefusal` allows a grant. */
const REFUSALS_RECORDED_PER_HOUR = 5;

/** Who a principal's token acts for, and the scopes it carries that the principal still holds. */
export interface ServiceCaller {
	kind: 'service';
	principalId: string;
	credentialId: string;
	scopes: Scope[];
}

/** A principal's credential for `/api/v2`: an issued token, or its static bearer secret. */
export const isPrincipalToken = (token: string) =>
	token.startsWith(PRINCIPAL_TOKEN_PREFIX) || token.startsWith(BEARER_SECRET_PREFIX);

/**
 * The scopes a token is issued with: those the request names (RFC 6749 §3.3,
 * space-separated), or, with no `scope`, all the principal holds. A name that
 * is not a scope and one the principal does not hold are refused alike, never
 * dropped: a client that asked for a scope and silently did not get it learns
 * so only from a 403 later. Answered in the catalogue's order, duplicates once.
 */
export function grantedScopes(requested: string | null, held: readonly Scope[]): Scope[] {
	if (held.length === 0) throw new OAuthError('invalid_scope', 'the client holds no scope');
	if (requested === null) return SCOPES.filter((scope) => held.includes(scope));

	const names = new Set(requested.split(' ').filter((name) => name !== ''));
	if (names.size === 0) throw new OAuthError('invalid_scope', 'scope names no scope');
	for (const name of names) {
		if (!isScope(name) || !held.includes(name)) {
			throw new OAuthError('invalid_scope', 'scope names a scope the client does not hold');
		}
	}

	return SCOPES.filter((scope) => names.has(scope));
}

/**
 * Issues a principal's access token, with its event, in one transaction.
 *
 * Authentication read the principal and the credential a moment ago, outside
 * any lock. Both are read again here under the principal's row lock, which
 * disabling it and changing its scopes take too: a principal disabled, a
 * credential revoked or a scope removed between the two is refused rather than
 * issued a token that outlives the change by fifteen minutes.
 */
export async function issuePrincipalToken(
	db: Db,
	input: {
		principalId: string;
		credentialId: string;
		scopes: Scope[];
		resource: string;
		now: Date;
		caller: TokenCaller;
	}
): Promise<AccessTokenResponse & { scope: string }> {
	return db.transaction(async (tx) => {
		const [principal] = await tx
			.select({ disabledAt: servicePrincipal.disabledAt, scopes: servicePrincipal.scopes })
			.from(servicePrincipal)
			.where(eq(servicePrincipal.id, input.principalId))
			.for('update');
		if (!principal || principal.disabledAt) {
			throw new OAuthError('invalid_client', 'principal disabled');
		}
		const [credential] = await tx
			.select({ id: servicePrincipalCredential.id })
			.from(servicePrincipalCredential)
			.where(
				and(
					eq(servicePrincipalCredential.id, input.credentialId),
					eq(servicePrincipalCredential.principalId, input.principalId),
					liveCredential(input.now)
				)
			);
		if (!credential) throw new OAuthError('invalid_client', 'credential no longer live');
		if (input.scopes.some((scope) => !principal.scopes.includes(scope))) {
			throw new OAuthError('invalid_scope', 'scope names a scope the client does not hold');
		}

		const token = PRINCIPAL_TOKEN_PREFIX + randomBytes(32).toString('base64url');
		await tx.insert(servicePrincipalToken).values({
			credentialId: input.credentialId,
			principalId: input.principalId,
			tokenHash: tokenDigest(token),
			scopes: input.scopes,
			resource: input.resource,
			expiresAt: new Date(input.now.getTime() + ACCESS_TTL_MS)
		});
		await recordEvent(tx, {
			action: 'service_principal.token_issued',
			actor: { type: 'service', id: input.principalId, credentialId: input.credentialId },
			subjectType: 'service_principal',
			subjectId: input.principalId,
			ip: input.caller.ip,
			ua: input.caller.ua,
			meta: { scopes: input.scopes }
		});

		return {
			access_token: token,
			token_type: 'Bearer' as const,
			expires_in: ACCESS_TTL_MS / 1000,
			scope: input.scopes.join(' ')
		};
	});
}

/** The token row with its credential and principal, whatever their state. */
async function lookup(db: Db, token: string) {
	const [row] = await db
		.select({
			principalId: servicePrincipalToken.principalId,
			credentialId: servicePrincipalToken.credentialId,
			scopes: servicePrincipalToken.scopes,
			resource: servicePrincipalToken.resource,
			expiresAt: servicePrincipalToken.expiresAt,
			credentialRevokedAt: servicePrincipalCredential.revokedAt,
			credentialExpiresAt: servicePrincipalCredential.expiresAt,
			disabledAt: servicePrincipal.disabledAt,
			heldScopes: servicePrincipal.scopes,
			lastUsedAt: servicePrincipal.lastUsedAt
		})
		.from(servicePrincipalToken)
		.innerJoin(
			servicePrincipalCredential,
			eq(servicePrincipalCredential.id, servicePrincipalToken.credentialId)
		)
		.innerJoin(servicePrincipal, eq(servicePrincipal.id, servicePrincipalToken.principalId))
		.where(eq(servicePrincipalToken.tokenHash, tokenDigest(token)));
	return row ?? null;
}

/**
 * Who a `tct_` token acts for at `resource`. The credential and the principal
 * are read on every call, not only at issue: revoking the credential or
 * disabling the principal ends its tokens at once, not fifteen minutes later.
 * The scopes are the token's, less any the principal has since lost.
 */
export async function verifyPrincipalToken(
	db: Db,
	token: string,
	resource: string,
	now: Date
): Promise<ServiceCaller> {
	if (token.startsWith(BEARER_SECRET_PREFIX)) return verifyBearerSecret(db, token, resource, now);

	const row = await lookup(db, token);
	// As for a grant's token: one answer for the client, the description for the record.
	if (!row) throw new OAuthError('invalid_token', 'unknown access token');
	if (row.expiresAt <= now) throw new OAuthError('invalid_token', 'access token expired');
	if (row.resource !== resource) {
		throw new OAuthError('invalid_token', 'resource differs from the token');
	}
	if (row.credentialRevokedAt) throw new OAuthError('invalid_token', 'credential revoked');
	if (row.credentialExpiresAt && row.credentialExpiresAt <= now) {
		throw new OAuthError('invalid_token', 'credential expired');
	}
	if (row.disabledAt) throw new OAuthError('invalid_token', 'principal disabled');

	await touchPrincipal(db, row, now);

	return {
		kind: 'service',
		principalId: row.principalId,
		credentialId: row.credentialId,
		scopes: row.scopes.filter(
			(scope): scope is Scope => isScope(scope) && row.heldScopes.includes(scope)
		)
	};
}

/** The last call, coarsened: a write per call would be a write per API call. */
async function touchPrincipal(
	db: Db,
	row: { principalId: string; lastUsedAt: Date | null },
	now: Date
): Promise<void> {
	// Decided from the row already read, so a call inside the window costs no
	// statement; the predicate still guards the write against a racing call.
	const stale = now.getTime() - LAST_USED_GRANULARITY_MS;
	if (row.lastUsedAt && row.lastUsedAt.getTime() >= stale) return;
	await db
		.update(servicePrincipal)
		.set({ lastUsedAt: now })
		.where(
			and(
				eq(servicePrincipal.id, row.principalId),
				or(isNull(servicePrincipal.lastUsedAt), lt(servicePrincipal.lastUsedAt, new Date(stale)))
			)
		);
}

/** The credential row of a static bearer secret with its principal, whatever their state. */
async function bearerLookup(db: Db, secret: string) {
	const [row] = await db
		.select({
			principalId: servicePrincipal.id,
			credentialId: servicePrincipalCredential.id,
			revokedAt: servicePrincipalCredential.revokedAt,
			expiresAt: servicePrincipalCredential.expiresAt,
			credentialUsedAt: servicePrincipalCredential.lastUsedAt,
			disabledAt: servicePrincipal.disabledAt,
			scopes: servicePrincipal.scopes,
			lastUsedAt: servicePrincipal.lastUsedAt
		})
		.from(servicePrincipalCredential)
		.innerJoin(servicePrincipal, eq(servicePrincipal.id, servicePrincipalCredential.principalId))
		.where(
			and(
				eq(servicePrincipalCredential.secretHash, tokenDigest(secret)),
				eq(servicePrincipalCredential.kind, 'bearer')
			)
		);
	return row ?? null;
}

/**
 * A static secret (`tcb_…`), for callers that can only send a fixed header: it
 * is presented itself, on every call, and carries all the principal's scopes.
 * It opens `/api/v2` and no other resource.
 */
async function verifyBearerSecret(
	db: Db,
	secret: string,
	resource: string,
	now: Date
): Promise<ServiceCaller> {
	const row = await bearerLookup(db, secret);
	if (!row) throw new OAuthError('invalid_token', 'unknown access token');
	if (!resource.endsWith('/api/v2')) {
		throw new OAuthError('invalid_token', 'resource differs from the token');
	}
	if (row.revokedAt) throw new OAuthError('invalid_token', 'credential revoked');
	if (row.expiresAt && row.expiresAt <= now) {
		throw new OAuthError('invalid_token', 'credential expired');
	}
	if (row.disabledAt) throw new OAuthError('invalid_token', 'principal disabled');

	await touchPrincipal(db, row, now);
	const stale = now.getTime() - LAST_USED_GRANULARITY_MS;
	if (!row.credentialUsedAt || row.credentialUsedAt.getTime() < stale) {
		await db
			.update(servicePrincipalCredential)
			.set({ lastUsedAt: now })
			.where(eq(servicePrincipalCredential.id, row.credentialId));
	}

	return {
		kind: 'service',
		principalId: row.principalId,
		credentialId: row.credentialId,
		scopes: row.scopes.filter(isScope)
	};
}

/**
 * RFC 7009 for a principal's token: that token ends, and nothing else. The
 * credential is the operator's to revoke; a client dropping one token it holds
 * must not cut off the others, or its other process mid-rotation. A static secret
 * is a credential, so presenting one here changes nothing.
 */
export async function revokePrincipalToken(
	db: Db,
	token: string,
	caller: TokenCaller = {}
): Promise<void> {
	await db.transaction(async (tx) => {
		const [row] = await tx
			.delete(servicePrincipalToken)
			.where(eq(servicePrincipalToken.tokenHash, tokenDigest(token)))
			.returning({
				principalId: servicePrincipalToken.principalId,
				credentialId: servicePrincipalToken.credentialId
			});
		if (!row) return;
		await recordEvent(tx, {
			action: 'service_principal.token_revoked',
			actor: { type: 'service', id: row.principalId, credentialId: row.credentialId },
			subjectType: 'service_principal',
			subjectId: row.principalId,
			ip: caller.ip,
			ua: caller.ua
		});
	});
}

/** The refusals above as the codes an auditor reads; any other under its OAuth code. */
const REFUSAL_REASONS: Record<string, string> = {
	'resource differs from the token': 'wrong_resource',
	'credential revoked': 'credential_revoked',
	'credential expired': 'credential_expired',
	'principal disabled': 'principal_disabled'
};

/**
 * A refused `tct_` token, on the terms `recordTokenRefusal` gives a grant's:
 * only a token this server issued, five a principal an hour, and never an
 * expired one, which a client presents in ordinary use before asking again.
 */
export async function recordPrincipalTokenRefusal(
	db: Db,
	input: { token: string; cause: OAuthError; caller?: TokenCaller }
): Promise<void> {
	if (input.cause.description === 'access token expired') return;
	const row = input.token.startsWith(BEARER_SECRET_PREFIX)
		? await bearerLookup(db, input.token)
		: await lookup(db, input.token);
	if (!row) return;

	const budget = await consumeRateLimit(db, {
		key: rateLimitKey('sp-refusal:access', row.principalId),
		limit: REFUSALS_RECORDED_PER_HOUR,
		windowSeconds: 3600
	});
	if (!budget.allowed) return;

	await recordEvent(db, {
		action: 'service_principal.access_token_refused',
		actor: { type: 'system', id: null },
		subjectType: 'service_principal',
		subjectId: row.principalId,
		ip: input.caller?.ip,
		ua: input.caller?.ua,
		meta: { reason: REFUSAL_REASONS[input.cause.description] ?? input.cause.code }
	});
}

/**
 * A lapsed token can only ever be refused, and nothing descends from it: no
 * refresh, no reuse to detect. Served by `service_principal_token_expires_idx`.
 */
export async function sweepPrincipalTokens(db: Db, now: Date): Promise<void> {
	await db.delete(servicePrincipalToken).where(lte(servicePrincipalToken.expiresAt, now));
}
