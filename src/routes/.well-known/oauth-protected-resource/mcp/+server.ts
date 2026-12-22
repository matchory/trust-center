import { getConfig } from '#lib/server/config/index.ts';
import type { RequestHandler } from './$types';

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
