/**
 * An OAuth error as RFC 6749 §5.2 names it. The token endpoint sends `code`
 * and `description` as `error` and `error_description`; the authorization
 * endpoint either redirects with them or, when the client or its redirect
 * cannot be trusted, shows them and goes nowhere.
 */
export type OAuthErrorCode =
	| 'invalid_request'
	| 'invalid_client'
	| 'invalid_grant'
	| 'unauthorized_client'
	| 'unsupported_grant_type'
	| 'unsupported_response_type'
	| 'invalid_scope'
	| 'invalid_target'
	| 'access_denied'
	| 'invalid_token';

export class OAuthError extends Error {
	readonly code: OAuthErrorCode;
	readonly description: string;

	constructor(code: OAuthErrorCode, description: string) {
		super(`${code}: ${description}`);
		this.name = 'OAuthError';
		this.code = code;
		this.description = description;
	}
}
