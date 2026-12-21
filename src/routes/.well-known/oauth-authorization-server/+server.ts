import { SCOPES } from '#lib/scopes.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { ASSERTION_GRANT } from '#lib/server/oauth/assertion.ts';
import { assertionGrantOffered } from '#lib/server/oauth/enterprise.ts';
import type { RequestHandler } from './$types';

/**
 * RFC 8414 metadata (operations spec §Identity and OAuth). No
 * `registration_endpoint`: a client identifies itself with a Client ID
 * Metadata Document, and `client_id_metadata_document_supported` with `none`
 * as the only auth method is what tells an MCP client to use one.
 *
 * `jwt-bearer` is listed only when an issuer is trusted: advertising a grant
 * the token endpoint answers `unsupported_grant_type` would mislead a client.
 * Client credentials, the client authentication methods a service principal
 * uses and the scopes it can hold are listed only while the JSON API is on,
 * for the same reason.
 */
export const GET: RequestHandler = () => {
	const { baseUrl, api } = getConfig();
	return Response.json(
		{
			issuer: baseUrl,
			authorization_endpoint: `${baseUrl}/auth/oauth/authorize`,
			token_endpoint: `${baseUrl}/auth/oauth/token`,
			revocation_endpoint: `${baseUrl}/auth/oauth/revoke`,
			response_types_supported: ['code'],
			grant_types_supported: [
				'authorization_code',
				'refresh_token',
				...(api.enabled ? ['client_credentials'] : []),
				...(assertionGrantOffered() ? [ASSERTION_GRANT] : [])
			],
			code_challenge_methods_supported: ['S256'],
			...(api.enabled
				? {
						token_endpoint_auth_methods_supported: [
							'none',
							'client_secret_basic',
							'client_secret_post',
							'private_key_jwt'
						],
						token_endpoint_auth_signing_alg_values_supported: ['RS256', 'ES256', 'EdDSA'],
						scopes_supported: SCOPES
					}
				: { token_endpoint_auth_methods_supported: ['none'] }),
			revocation_endpoint_auth_methods_supported: ['none'],
			client_id_metadata_document_supported: true,
			authorization_response_iss_parameter_supported: true
		},
		{ headers: { 'cache-control': 'public, max-age=300' } }
	);
};
