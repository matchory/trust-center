import { and, eq, isNull, lt, lte, or } from 'drizzle-orm';
import { isScope, SCOPES, type Scope } from '../../scopes';
import type { AuditReason } from '../../admin/audit-subject';
import { recordEvent } from '../audit';
import type { Db } from '../db';
import { servicePrincipal, servicePrincipalCredential, servicePrincipalToken } from '../db/schema';
import { OAuthError } from '../oauth/errors';
import type { AccessTokenResponse, TokenCaller } from '../oauth/tokens';
import { consumeRateLimit, rateLimitKey } from '../ratelimit';
import { newSecret, tokenDigest } from '../crypto/token';
import { BEARER_SECRET_PREFIX, liveCredential } from './store';

export const PRINCIPAL_TOKEN_PREFIX = 'tct_';

const ACCESS_TTL_MS = 15 * 60_000;
const LAST_USED_GRANULARITY_MS = 5 * 60_000;
const REFUSALS_RECORDED_PER_HOUR = 5;

export interface ServiceCaller {
	kind: 'service';
	principalId: string;
	credentialId: string;
	scopes: Scope[];
}

export const isPrincipalToken = (token: string) =>
	token.startsWith(PRINCIPAL_TOKEN_PREFIX) || token.startsWith(BEARER_SECRET_PREFIX);

/** Refused, never dropped: the client would learn of a missing scope only from a later 403. */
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

// Read again under the principal's lock, or a token could outlive a disable, revocation or scope
// change made since authentication.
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

		const token = newSecret(PRINCIPAL_TOKEN_PREFIX);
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

export async function verifyPrincipalToken(
	db: Db,
	token: string,
	resource: string,
	now: Date
): Promise<ServiceCaller> {
	if (token.startsWith(BEARER_SECRET_PREFIX)) return verifyBearerSecret(db, token, resource, now);

	const row = await lookup(db, token);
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

async function touchPrincipal(
	db: Db,
	row: { principalId: string; lastUsedAt: Date | null },
	now: Date
): Promise<void> {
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

async function revokeBearerSecret(db: Db, secret: string, caller: TokenCaller): Promise<void> {
	await db.transaction(async (tx) => {
		const [row] = await tx
			.update(servicePrincipalCredential)
			.set({ revokedAt: new Date() })
			.where(
				and(
					eq(servicePrincipalCredential.secretHash, tokenDigest(secret)),
					eq(servicePrincipalCredential.kind, 'bearer'),
					isNull(servicePrincipalCredential.revokedAt)
				)
			)
			.returning({
				id: servicePrincipalCredential.id,
				principalId: servicePrincipalCredential.principalId
			});
		if (!row) return;
		await recordEvent(tx, {
			action: 'service_principal.credential_revoked',
			actor: { type: 'service', id: row.principalId, credentialId: row.id },
			subjectType: 'service_principal',
			subjectId: row.principalId,
			ip: caller.ip,
			ua: caller.ua,
			meta: { credentialId: row.id }
		});
	});
}

export async function revokePrincipalToken(
	db: Db,
	token: string,
	caller: TokenCaller = {}
): Promise<void> {
	if (token.startsWith(BEARER_SECRET_PREFIX)) return revokeBearerSecret(db, token, caller);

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

const REFUSAL_REASONS: Record<string, AuditReason> = {
	'resource differs from the token': 'wrong_resource',
	'credential revoked': 'credential_revoked',
	'credential expired': 'credential_expired',
	'principal disabled': 'principal_disabled'
};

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

export async function sweepPrincipalTokens(db: Db, now: Date): Promise<void> {
	await db.delete(servicePrincipalToken).where(lte(servicePrincipalToken.expiresAt, now));
}
