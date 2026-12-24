import { and, eq, gt, isNull } from 'drizzle-orm';
import { getConfig } from '../config';
import type { Db } from '../db';
import { agentResourceUrl } from '../http/agent-auth';
import { oauthGrant, oauthRegisteredClient, oauthToken, staffUser } from '../db/schema';
import type { Role } from '../ops/define';
import { assertRedirectAllowed, resolveClient, type ResolvedClient } from './clients';
import { OAuthError, type OAuthErrorCode } from './errors';
import { connectionBlocked, createGrant } from './grants';
import { issueCode } from './tokens';

export class ConnectionBlocked extends Error {
	constructor() {
		super('a revocation blocks this client from connecting this person');
	}
}

export interface AuthorizeRequest {
	client: ResolvedClient;
	redirectUri: string;
	/** Null only for a registered client, whose secret stands in for it. */
	codeChallenge: string | null;
	state: string | null;
	resource: string;
}

// `redirect` is null until verified: an unverified one must not receive the error (RFC 6749
// §4.1.2.1).
export class AuthorizeError extends Error {
	constructor(
		readonly code: OAuthErrorCode,
		readonly description: string,
		readonly redirect: string | null
	) {
		super(`${code}: ${description}`);
		this.name = 'AuthorizeError';
	}
}

/** Unauthenticated, and naming an uncached client makes the server fetch a document. */
export const AUTHORIZE_LIMIT_PER_MINUTE = 20;

export function agentResources(): string[] {
	const { mcp, api } = getConfig();
	return [
		...(mcp.enabled ? [agentResourceUrl('mcp')] : []),
		...(api.enabled ? [agentResourceUrl('api')] : [])
	];
}

export function redirectWith(
	redirectUri: string,
	params: Record<string, string>,
	state: string | null
): string {
	const target = new URL(redirectUri);
	for (const [key, value] of Object.entries(params)) target.searchParams.set(key, value);
	if (state !== null) target.searchParams.set('state', state);
	target.searchParams.set('iss', getConfig().baseUrl);
	return target.href;
}

export async function validateAuthorizeRequest(
	db: Db,
	params: URLSearchParams,
	opts: Parameters<typeof resolveClient>[2] = {}
): Promise<AuthorizeRequest> {
	const clientIdUrl = params.get('client_id');
	const redirectUri = params.get('redirect_uri');
	if (!clientIdUrl) throw new AuthorizeError('invalid_request', 'client_id is required', null);
	if (!redirectUri) throw new AuthorizeError('invalid_request', 'redirect_uri is required', null);

	let client: ResolvedClient;
	try {
		client = await resolveClient(db, clientIdUrl, opts);
		assertRedirectAllowed(client, redirectUri);
	} catch (cause) {
		if (cause instanceof OAuthError) throw new AuthorizeError(cause.code, cause.description, null);
		throw cause;
	}

	const state = params.get('state');
	const refuse = (code: OAuthErrorCode, description: string): never => {
		throw new AuthorizeError(
			code,
			description,
			redirectWith(redirectUri, { error: code, error_description: description }, state)
		);
	};

	if (params.get('response_type') !== 'code') {
		refuse('unsupported_response_type', 'only response_type=code is supported');
	}
	const codeChallenge = params.get('code_challenge');
	const method = params.get('code_challenge_method');
	// The vendors a client is registered for send PKCE as an option or not at all.
	if (
		client.registered
			? codeChallenge
				? method !== 'S256'
				: method !== null
			: !codeChallenge || method !== 'S256'
	) {
		refuse('invalid_request', 'PKCE with code_challenge_method=S256 is required');
	}
	const resources = params.getAll('resource');
	if (client.registered) {
		const mcp = agentResourceUrl('mcp');
		if (!agentResources().includes(mcp) || resources.some((named) => named !== mcp)) {
			refuse('invalid_target', `a registered client connects to ${mcp} only`);
		}
		return { client, redirectUri, codeChallenge: codeChallenge || null, state, resource: mcp };
	}
	const resource = resources[0];
	if (resources.length !== 1 || !agentResources().includes(resource!)) {
		refuse('invalid_target', `resource must be one of ${agentResources().join(', ')}`);
	}

	return { client, redirectUri, codeChallenge: codeChallenge!, state, resource: resource! };
}

// A resubmitted form carries the same PKCE challenge and reuses its grant, but only while the first
// code is unexpired: later, a code would be minted with no event.
export async function approveAuthorization(
	db: Db,
	request: AuthorizeRequest,
	input: { staffId: string; role: Role; ip?: string }
): Promise<string | null> {
	return db.transaction(async (raw) => {
		const tx = raw as unknown as Db;
		// Locked, so a concurrent end of their access either sees this grant committed or is seen here.
		const [person] = await tx
			.select({ disabledAt: staffUser.disabledAt, lastLoginAt: staffUser.lastLoginAt })
			.from(staffUser)
			.where(eq(staffUser.id, input.staffId))
			.for('update');
		if (!person?.lastLoginAt || person.disabledAt !== null) return null;
		if (request.client.registered) await holdRegisteredClient(tx, request);
		// Read under the person's lock, which SCIM and a refused sign-in also revoke under.
		if (await connectionBlocked(tx, { staffId: input.staffId, clientId: request.client.id })) {
			throw new ConnectionBlocked();
		}
		const [existing] = await tx
			.select({ id: oauthGrant.id })
			.from(oauthGrant)
			.innerJoin(oauthToken, eq(oauthToken.grantId, oauthGrant.id))
			.where(
				and(
					eq(oauthGrant.staffUserId, input.staffId),
					eq(oauthGrant.clientId, request.client.id),
					eq(oauthGrant.resource, request.resource),
					eq(oauthGrant.consentedRole, input.role),
					isNull(oauthGrant.revokedAt),
					eq(oauthToken.kind, 'code'),
					request.codeChallenge === null
						? isNull(oauthToken.codeChallenge)
						: eq(oauthToken.codeChallenge, request.codeChallenge),
					eq(oauthToken.redirectUri, request.redirectUri),
					gt(oauthToken.expiresAt, new Date())
				)
			)
			.limit(1);
		const grantId =
			existing?.id ??
			(await createGrant(tx, {
				staffId: input.staffId,
				clientId: request.client.id,
				clientHost: request.client.host,
				resource: request.resource,
				consentedRole: input.role,
				ip: input.ip
			}));
		return issueCode(tx, {
			grantId,
			codeChallenge: request.codeChallenge,
			redirectUri: request.redirectUri
		});
	});
}

/** Locked, so ending the client's connections waits for this one and then sees it. */
async function holdRegisteredClient(tx: Db, request: AuthorizeRequest): Promise<void> {
	const [client] = await tx
		.select({ redirectUri: oauthRegisteredClient.redirectUri })
		.from(oauthRegisteredClient)
		.where(
			and(
				eq(oauthRegisteredClient.clientId, request.client.id),
				isNull(oauthRegisteredClient.deletedAt)
			)
		)
		.for('share');
	if (client?.redirectUri !== request.redirectUri) {
		throw new AuthorizeError('invalid_client', 'the client was changed or deleted', null);
	}
}
