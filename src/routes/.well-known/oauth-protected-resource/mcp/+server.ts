import { getConfig } from '#lib/server/config/index.ts';
import { agentResourceUrl } from '#lib/server/http/agent-auth.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = () => {
	const { baseUrl } = getConfig();
	return Response.json(
		{
			resource: agentResourceUrl('mcp'),
			authorization_servers: [baseUrl],
			bearer_methods_supported: ['header'],
			resource_name: 'Trust Center'
		},
		{ headers: { 'cache-control': 'public, max-age=300' } }
	);
};
