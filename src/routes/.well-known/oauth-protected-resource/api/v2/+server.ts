import { getConfig } from '#lib/server/config/index.ts';
import type { RequestHandler } from './$types';

/**
 * RFC 9728 metadata for `/api/v2`, at the path RFC 9728 §3.1 derives from the
 * resource's: where a client finds the authorization server that issues
 * tokens for it. `/api/v2`'s 401 names this document.
 */
export const GET: RequestHandler = () => {
	const { baseUrl } = getConfig();
	return Response.json(
		{
			resource: `${baseUrl}/api/v2`,
			authorization_servers: [baseUrl],
			bearer_methods_supported: ['header'],
			resource_name: 'Trust Center JSON API'
		},
		{ headers: { 'cache-control': 'public, max-age=300' } }
	);
};
