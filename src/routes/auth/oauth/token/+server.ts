import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { ASSERTION_GRANT, MAX_ASSERTION_LENGTH } from '#lib/server/oauth/assertion.ts';
import { assertionGrantOffered, exchangeAssertion } from '#lib/server/oauth/enterprise.ts';
import { OAuthError } from '#lib/server/oauth/errors.ts';
import { agentResourceUrl } from '#lib/server/http/agent-auth.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { consumeRateLimit, rateLimitKey } from '#lib/server/ratelimit.ts';
import {
	authenticateRegisteredClient,
	claimedClientId,
	isRegisteredClientId
} from '#lib/server/oauth/registered.ts';
import { exchangeCode, recordTokenRefusal, refresh } from '#lib/server/oauth/tokens.ts';
import { authenticateClient } from '#lib/server/service-principals/client-auth.ts';
import { grantedScopes, issuePrincipalToken } from '#lib/server/service-principals/tokens.ts';
import type { RequestHandler } from './$types';

const NO_STORE = { 'cache-control': 'no-store', pragma: 'no-cache' };

function oauthError(code: string, description: string): Response {
	return Response.json(
		{ error: code, error_description: description },
		{ status: 400, headers: NO_STORE }
	);
}

const CLIENT_CREDENTIALS = 'client_credentials';

const ISSUE_LIMIT = 60;
const ISSUE_WINDOW_S = 3600;

function unsupportedGrant(offered: { assertion: boolean; clientCredentials: boolean }): Response {
	const grants = [
		'authorization_code',
		'refresh_token',
		...(offered.clientCredentials ? [CLIENT_CREDENTIALS] : []),
		...(offered.assertion ? [ASSERTION_GRANT] : [])
	];
	return oauthError(
		'unsupported_grant_type',
		`grant_type must be ${grants.slice(0, -1).join(', ')} or ${grants.at(-1)}`
	);
}

/** RFC 6749 §5.2. No description, so the answer never says which client ids exist. */
function invalidClient(usedBasic: boolean): Response {
	return Response.json(
		{ error: 'invalid_client' },
		{
			status: 401,
			headers: {
				...NO_STORE,
				...(usedBasic ? { 'www-authenticate': 'Basic realm="trust-center"' } : {})
			}
		}
	);
}

export const POST: RequestHandler = async (event) => {
	const { request } = event;
	let form: FormData;
	try {
		form = await request.formData();
	} catch {
		return oauthError('invalid_request', 'the body must be application/x-www-form-urlencoded');
	}
	const field = (name: string) => {
		const value = form.get(name);
		return typeof value === 'string' && value !== '' ? value : null;
	};
	const clientIdUrl = field('client_id');
	if (form.getAll('resource').length > 1) {
		return oauthError('invalid_target', 'at most one resource may be named');
	}
	const resource = field('resource') ?? undefined;
	// Otherwise the secret checked would depend on how a proxy ordered the body.
	if (
		['client_secret', 'client_assertion', 'client_assertion_type'].some(
			(name) => form.getAll(name).length > 1
		)
	) {
		return oauthError('invalid_request', 'client authentication fields may be given only once');
	}
	const caller = {
		ip: clientIp(event) ?? undefined,
		ua: request.headers.get('user-agent') ?? undefined
	};
	const assertionOffered = assertionGrantOffered();
	const { api, baseUrl } = getConfig();
	const authorization = request.headers.get('authorization');
	let presented: { kind: 'code' | 'refresh'; token: string } | null = null;
	const secretClient = {
		clientId: clientIdUrl,
		authorization,
		clientSecret: field('client_secret')
	};
	const claimed = claimedClientId(secretClient);
	const registered = claimed !== null && isRegisteredClientId(claimed);
	// Before the code or token is looked at, so a wrong secret learns nothing about either.
	const secretChecked = async () => {
		if (registered) await authenticateRegisteredClient(getDb(), { ...secretClient, ip: caller.ip });
		return registered;
	};

	try {
		switch (field('grant_type')) {
			case 'authorization_code': {
				const code = field('code');
				const codeVerifier = field('code_verifier');
				const redirectUri = field('redirect_uri');
				if (!code || !redirectUri || !claimed || !(codeVerifier || registered)) {
					return oauthError(
						'invalid_request',
						'code, code_verifier, redirect_uri and client_id are required'
					);
				}
				const checked = await secretChecked();
				presented = { kind: 'code', token: code };
				const tokens = await exchangeCode(getDb(), {
					secretChecked: checked,
					code,
					codeVerifier,
					redirectUri,
					clientIdUrl: claimed,
					resource,
					caller
				});
				return Response.json(tokens, { headers: NO_STORE });
			}
			case 'refresh_token': {
				const refreshToken = field('refresh_token');
				if (!refreshToken || !claimed) {
					return oauthError('invalid_request', 'refresh_token and client_id are required');
				}
				const checked = await secretChecked();
				presented = { kind: 'refresh', token: refreshToken };
				const tokens = await refresh(getDb(), {
					secretChecked: checked,
					refreshToken,
					clientIdUrl: claimed,
					resource,
					caller
				});
				return Response.json(tokens, { headers: NO_STORE });
			}
			case ASSERTION_GRANT: {
				if (!assertionOffered) break;
				const assertion = field('assertion');
				if (!assertion || !clientIdUrl) {
					return oauthError('invalid_request', 'assertion and client_id are required');
				}
				// Before anything decodes it: nested JSON is costly to parse, and anyone may post.
				if (assertion.length > MAX_ASSERTION_LENGTH) {
					return oauthError('invalid_request', 'assertion is too long');
				}
				const tokens = await exchangeAssertion(getDb(), {
					assertion,
					clientIdUrl,
					resource,
					caller
				});
				return Response.json(tokens, { headers: NO_STORE });
			}
			case CLIENT_CREDENTIALS: {
				if (!api.enabled) break;
				if (resource !== agentResourceUrl('api')) {
					return oauthError('invalid_target', `resource must be ${agentResourceUrl('api')}`);
				}
				const db = getDb();
				const client = await authenticateClient(
					db,
					{
						authorization,
						clientId: clientIdUrl,
						clientSecret: field('client_secret'),
						clientAssertionType: field('client_assertion_type'),
						clientAssertion: field('client_assertion'),
						ip: caller.ip
					},
					{ issuer: baseUrl }
				);
				// After authentication, so nobody else can spend the principal's allowance.
				const issue = await consumeRateLimit(db, {
					key: rateLimitKey('sp-issue:principal', client.principalId),
					limit: ISSUE_LIMIT,
					windowSeconds: ISSUE_WINDOW_S
				});
				if (!issue.allowed) {
					return Response.json(
						{
							error: 'invalid_request',
							error_description: 'too many tokens; reuse the access token until it expires'
						},
						{
							status: 429,
							headers: {
								...NO_STORE,
								'retry-after': String(issue.retryAfterSeconds || ISSUE_WINDOW_S)
							}
						}
					);
				}
				const tokens = await issuePrincipalToken(db, {
					principalId: client.principalId,
					credentialId: client.credentialId,
					scopes: grantedScopes(field('scope'), client.scopes),
					resource,
					now: new Date(),
					caller
				});
				return Response.json(tokens, { headers: NO_STORE });
			}
		}
		return unsupportedGrant({ assertion: assertionOffered, clientCredentials: api.enabled });
	} catch (cause) {
		if (!(cause instanceof OAuthError)) throw cause;
		if (presented) await recordTokenRefusal(getDb(), { ...presented, cause, caller });
		// The other grants' clients are public, so their reason gives nothing away.
		if (
			cause.code === 'invalid_client' &&
			(registered || field('grant_type') === CLIENT_CREDENTIALS)
		) {
			return invalidClient(authorization !== null && /^basic /i.test(authorization));
		}
		return oauthError(cause.code, cause.description);
	}
};
