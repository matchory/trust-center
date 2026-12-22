import { getConfig } from '#lib/server/config/index.ts';
import type { RequestHandler } from './$types';

/** RFC 9728 §3.1 derives this path from the resource's. */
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
