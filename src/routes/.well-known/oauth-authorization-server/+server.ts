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
 */
export const GET: RequestHandler = () => {
	const { baseUrl } = getConfig();
	return Response.json(
		{
			issuer: baseUrl,
			authorization_endpoint: `${baseUrl}/oauth/authorize`,
			token_endpoint: `${baseUrl}/oauth/token`,
			revocation_endpoint: `${baseUrl}/oauth/revoke`,
			response_types_supported: ['code'],
			grant_types_supported: [
				'authorization_code',
				'refresh_token',
				...(assertionGrantOffered() ? [ASSERTION_GRANT] : [])
			],
			code_challenge_methods_supported: ['S256'],
			token_endpoint_auth_methods_supported: ['none'],
			revocation_endpoint_auth_methods_supported: ['none'],
			client_id_metadata_document_supported: true,
			authorization_response_iss_parameter_supported: true
		},
		{ headers: { 'cache-control': 'public, max-age=300' } }
	);
};
