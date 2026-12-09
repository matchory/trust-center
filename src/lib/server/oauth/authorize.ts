import { getConfig } from '../config';
import type { Db } from '../db';
import { assertRedirectAllowed, resolveClient, type ResolvedClient } from './clients';
import { OAuthError, type OAuthErrorCode } from './errors';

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

/** The protected resources this deployment issues tokens for: `/mcp` in phase 1a. */
export function mcpResource(): string {
	return `${getConfig().baseUrl}/mcp`;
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
	const resource = params.get('resource');
	if (resource !== mcpResource()) {
		refuse('invalid_target', `resource must be ${mcpResource()}`);
	}

	return { client, redirectUri, codeChallenge: codeChallenge!, state, resource: resource! };
}
