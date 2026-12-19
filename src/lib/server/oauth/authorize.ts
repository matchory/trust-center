import { and, eq, gt, isNull } from 'drizzle-orm';
import { getConfig } from '../config';
import type { Db } from '../db';
import { oauthGrant, oauthToken, staffUser } from '../db/schema';
import type { Role } from '../ops/define';
import { assertRedirectAllowed, resolveClient, type ResolvedClient } from './clients';
import { OAuthError, type OAuthErrorCode } from './errors';
import { connectionBlocked, createGrant } from './grants';
import { issueCode } from './tokens';

/** A consent refused because a revocation the person may not lift blocks the client. */
export class ConnectionBlocked extends Error {
	constructor() {
		super('a revocation blocks this client from connecting this person');
	}
}

export interface AuthorizeRequest {
	client: ResolvedClient;
	redirectUri: string;
	codeChallenge: string;
	state: string | null;
	resource: string;
}

/**
 * A refusal of an authorization request. `redirect` is where to send the
 * person with the error, once the client and its redirect are trusted; before
 * that it is null and the error is shown, never sent anywhere (RFC 6749
 * §4.1.2.1: an unverified redirect must not receive the error).
 */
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

/**
 * Authorization requests per client address per minute. The endpoint is
 * unauthenticated, and a request naming a client this deployment has not
 * cached makes it fetch a document on a stranger's behalf; a person
 * connecting an agent needs a handful.
 */
export const AUTHORIZE_LIMIT_PER_MINUTE = 20;

/**
 * The protected resources this deployment issues tokens for (operations spec
 * §Identity and OAuth): MCP and the JSON API, each only while its switch is on.
 */
export function agentResources(): string[] {
	const { baseUrl, mcp, api } = getConfig();
	return [
		...(mcp.enabled ? [`${baseUrl}/mcp`] : []),
		...(api.enabled ? [`${baseUrl}/api/v2`] : [])
	];
}

/** `redirectUri` with the outcome, `state` and `iss` (RFC 9207) appended. */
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

/**
 * Checks an authorization request in the order trust allows (operations spec
 * §Identity and OAuth): the client from its metadata document and the
 * redirect against it first, refusing without a redirect; then PKCE S256 and
 * the resource, refusing to the now-trusted redirect. The endpoint and the
 * consent page both run it, so the page never shows consent for a request the
 * endpoint would not have accepted.
 */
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
	if (!codeChallenge || params.get('code_challenge_method') !== 'S256') {
		refuse('invalid_request', 'PKCE with code_challenge_method=S256 is required');
	}
	// One resource per grant: a grant row names one, and a token good at both
	// would be a token whose loss costs both. A client that wants both
	// connects twice (RFC 8707 §2 lets the server refuse several).
	const resources = params.getAll('resource');
	const resource = resources[0];
	if (resources.length !== 1 || !agentResources().includes(resource!)) {
		refuse('invalid_target', `resource must be one of ${agentResources().join(', ')}`);
	}

	return { client, redirectUri, codeChallenge: codeChallenge!, state, resource: resource! };
}

/**
 * The person's approval of `request`: its grant and a code for it.
 *
 * A consent form submitted twice (a double click, a resubmit after a slow
 * answer) carries the same request, and its PKCE challenge is the client's
 * random per request. So a live grant of this person, client and resource
 * that already has a code for this challenge and redirect is this same
 * consent: it is reused, with a second code, rather than doubled. Two
 * connections a person makes on purpose never share a challenge. The person's
 * row is locked for the check, so two submits at once cannot both find
 * nothing.
 *
 * Only while that code has not expired, which is as long as a resubmit can be
 * the same act. A spent code row is kept for the grant's life and the form is
 * not single-use, so without the bound the same form posted months later
 * would mint a code on the old grant with no event; past it, the submit is a
 * consent of its own, with its own grant and `oauth_grant.created`.
 */
export async function approveAuthorization(
	db: Db,
	request: AuthorizeRequest,
	input: { staffId: string; role: Role; ip?: string }
): Promise<string | null> {
	return db.transaction(async (raw) => {
		// A transaction carries the same query API as `Db`, which is all these use.
		const tx = raw as unknown as Db;
		// Locked, so a deactivation in flight either sees this grant committed or
		// waits for it; and checked under the lock, so one that committed first
		// leaves nobody here to lend an agent to.
		const [person] = await tx
			.select({ disabledAt: staffUser.disabledAt })
			.from(staffUser)
			.where(eq(staffUser.id, input.staffId))
			.for('update');
		if (!person || person.disabledAt !== null) return null;
		// An admin's, SCIM's or a refused sign-in's revocation is not the person's
		// to overrule (`blocksConnection`). Read under the person's lock, which SCIM
		// and a refused sign-in revoke under: one that committed first is seen
		// here, and one after ends this grant with the rest.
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
					eq(oauthToken.codeChallenge, request.codeChallenge),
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
