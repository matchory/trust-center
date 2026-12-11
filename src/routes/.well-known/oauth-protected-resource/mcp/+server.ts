import { getConfig } from '#lib/server/config/index.ts';
import type { RequestHandler } from './$types';

/**
 * RFC 9728 metadata for `/mcp`: where a client finds the authorization server
 * that issues tokens for it. `/mcp`'s 401 names this document.
 */
export const GET: RequestHandler = () => {
	const { baseUrl } = getConfig();
	return Response.json(
		{
			resource: `${baseUrl}/mcp`,
			authorization_servers: [baseUrl],
			bearer_methods_supported: ['header'],
			resource_name: 'Trust Center'
		},
		{ headers: { 'cache-control': 'public, max-age=300' } }
	);
};
