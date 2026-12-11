import { getDb } from '#lib/server/db/instance.ts';
import { ASSERTION_GRANT, MAX_ASSERTION_LENGTH } from '#lib/server/oauth/assertion.ts';
import { assertionGrantOffered, exchangeAssertion } from '#lib/server/oauth/enterprise.ts';
import { OAuthError } from '#lib/server/oauth/errors.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { exchangeCode, recordTokenRefusal, refresh } from '#lib/server/oauth/tokens.ts';
import type { RequestHandler } from './$types';

/** RFC 6749 §5.1: token responses are never cached. */
const NO_STORE = { 'cache-control': 'no-store', pragma: 'no-cache' };

function oauthError(code: string, description: string): Response {
	return Response.json(
		{ error: code, error_description: description },
		{ status: 400, headers: NO_STORE }
	);
}

function unsupportedGrant(assertionOffered: boolean): Response {
	return oauthError(
		'unsupported_grant_type',
		assertionOffered
			? 'grant_type must be authorization_code, refresh_token or urn:ietf:params:oauth:grant-type:jwt-bearer'
			: 'grant_type must be authorization_code or refresh_token'
	);
}

/**
 * The token endpoint: an authorization code with its PKCE verifier, a
 * refresh token, or (only when an issuer is trusted) a Claude-issued identity
 * assertion, for a public client (no secret: PKCE and the code's binding
 * to the client are the proof). A client need not repeat the resource here:
 * the code and the grant each name the one they were issued for, and a
 * default of either resource would refuse every client of the other.
 *
 * The assertion grant leaves `presented` null: `recordTokenRefusal` is for a
 * code or refresh token that names a grant, and an assertion names none.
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
	const caller = {
		ip: clientIp(event) ?? undefined,
		ua: request.headers.get('user-agent') ?? undefined
	};
	// What was presented, for the event of a refusal (`recordTokenRefusal`).
	const assertionOffered = assertionGrantOffered();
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
		}
		return unsupportedGrant(assertionOffered);
	} catch (cause) {
		if (!(cause instanceof OAuthError)) throw cause;
		if (presented) await recordTokenRefusal(getDb(), { ...presented, cause, caller });
		return oauthError(cause.code, cause.description);
	}
};
