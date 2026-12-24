import { SCOPES } from '#lib/scopes.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { ASSERTION_GRANT } from '#lib/server/oauth/assertion.ts';
import { assertionGrantOffered } from '#lib/server/oauth/enterprise.ts';
import type { RequestHandler } from './$types';

/** Lists only what the token endpoint accepts under this configuration. */
export const GET: RequestHandler = () => {
	const { baseUrl, api, mcp } = getConfig();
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
				: {
						// `none` stays first and present: Claude presents its metadata document only then.
						token_endpoint_auth_methods_supported: mcp.enabled
							? ['none', 'client_secret_basic', 'client_secret_post']
							: ['none']
					}),
			revocation_endpoint_auth_methods_supported: mcp.enabled
				? ['none', 'client_secret_basic', 'client_secret_post']
				: ['none'],
			client_id_metadata_document_supported: true,
			authorization_response_iss_parameter_supported: true
		},
		{ headers: { 'cache-control': 'public, max-age=300' } }
	);
};
