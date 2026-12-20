import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { ASSERTION_GRANT, MAX_ASSERTION_LENGTH } from '#lib/server/oauth/assertion.ts';
import { assertionGrantOffered, exchangeAssertion } from '#lib/server/oauth/enterprise.ts';
import { OAuthError } from '#lib/server/oauth/errors.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { consumeRateLimit, rateLimitKey } from '#lib/server/ratelimit.ts';
import { exchangeCode, recordTokenRefusal, refresh } from '#lib/server/oauth/tokens.ts';
import { authenticateClient } from '#lib/server/service-principals/client-auth.ts';
import { grantedScopes, issuePrincipalToken } from '#lib/server/service-principals/tokens.ts';
import type { RequestHandler } from './$types';

/** RFC 6749 §5.1: token responses are never cached. */
const NO_STORE = { 'cache-control': 'no-store', pragma: 'no-cache' };

function oauthError(code: string, description: string): Response {
	return Response.json(
		{ error: code, error_description: description },
		{ status: 400, headers: NO_STORE }
	);
}

const CLIENT_CREDENTIALS = 'client_credentials';

/**
 * Tokens one service principal may be issued an hour. Each issuance writes a
 * token row and an audit event, and a token lasts fifteen minutes, so an
 * integration that reuses its token needs four an hour; one that fetches a
 * token per call would fill the log, and is told to reuse it instead.
 */
const ISSUE_LIMIT = 60;
const ISSUE_WINDOW_S = 3600;

/** Names only the grants offered, so a client is never pointed at one it will be refused. */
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

/**
 * RFC 6749 §5.2: a failed client authentication is a 401, and one that came
 * by Basic is challenged for it. No description: an unknown client, a wrong
 * secret, a bad signature and a throttled attempt read the same, so the answer
 * says nothing about which client ids exist.
 */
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

/**
 * The token endpoint: an authorization code with its PKCE verifier, a
 * refresh token, or (only when an issuer is trusted) a Claude-issued identity
 * assertion, for a public client (no secret: PKCE and the code's binding
 * to the client are the proof). And, only while the JSON API is on, client
 * credentials for a service principal, which authenticates with a secret or a
 * `private_key_jwt` assertion and is issued an access token for `/api/v2`. A client need not repeat the resource here:
 * the code and the grant each name the one they were issued for, and a
 * default of either resource would refuse every client of the other.
 *
 * The assertion and client-credentials grants leave `presented` null:
 * `recordTokenRefusal` is for a code or refresh token that names a grant, and
 * neither presents one.
 */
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
	// One resource or none (RFC 8707 §2.2). Two would be answered for the
	// first and say nothing of the second, where the authorization endpoint
	// refuses the same request.
	if (form.getAll('resource').length > 1) {
		return oauthError('invalid_target', 'at most one resource may be named');
	}
	const resource = field('resource') ?? undefined;
	// A client authentication field given twice is refused rather than read
	// for its first value: which secret or assertion was checked would then
	// depend on how a proxy or a library ordered the body.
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
	// What was presented, for the event of a refusal (`recordTokenRefusal`).
	const assertionOffered = assertionGrantOffered();
	const { api, baseUrl } = getConfig();
	const authorization = request.headers.get('authorization');
	let presented: { kind: 'code' | 'refresh'; token: string } | null = null;

	try {
		switch (field('grant_type')) {
			case 'authorization_code': {
				const code = field('code');
				const codeVerifier = field('code_verifier');
				const redirectUri = field('redirect_uri');
				if (!code || !codeVerifier || !redirectUri || !clientIdUrl) {
					return oauthError(
						'invalid_request',
						'code, code_verifier, redirect_uri and client_id are required'
					);
				}
				presented = { kind: 'code', token: code };
				const tokens = await exchangeCode(getDb(), {
					code,
					codeVerifier,
					redirectUri,
					clientIdUrl,
					resource,
					caller
				});
				return Response.json(tokens, { headers: NO_STORE });
			}
			case 'refresh_token': {
				const refreshToken = field('refresh_token');
				if (!refreshToken || !clientIdUrl) {
					return oauthError('invalid_request', 'refresh_token and client_id are required');
				}
				presented = { kind: 'refresh', token: refreshToken };
				const tokens = await refresh(getDb(), { refreshToken, clientIdUrl, resource, caller });
				return Response.json(tokens, { headers: NO_STORE });
			}
			case ASSERTION_GRANT: {
				// Not offered without a trusted issuer: answered as any unknown grant.
				if (!assertionOffered) break;
				const assertion = field('assertion');
				if (!assertion || !clientIdUrl) {
					return oauthError('invalid_request', 'assertion and client_id are required');
				}
				// Before anything decodes it: the endpoint is open to anyone, and a
				// large body of nested JSON costs gigabytes to parse.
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
				// Not offered with the API off: answered as any unknown grant.
				if (!api.enabled) break;
				// The one resource a principal's token is for. Checked before the
				// client is, as it needs nothing the client proves.
				if (resource !== `${baseUrl}/api/v2`) {
					return oauthError('invalid_target', `resource must be ${baseUrl}/api/v2`);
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
				// After authentication, so only the principal's own requests spend
				// its allowance, and before the insert, so a refusal writes nothing.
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
		// The bare 401 is client credentials' alone: the other grants' clients
		// are public, so their reason gives nothing away and is the only clue.
		if (cause.code === 'invalid_client' && field('grant_type') === CLIENT_CREDENTIALS) {
			return invalidClient(authorization !== null && /^basic /i.test(authorization));
		}
		return oauthError(cause.code, cause.description);
	}
};
