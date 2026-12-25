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
	| 'invalid_token'
	| 'unsupported_token_type';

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
