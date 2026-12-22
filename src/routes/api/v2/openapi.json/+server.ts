import { getConfig } from '#lib/server/config/index.ts';
import { listOperations } from '#lib/server/ops/index.ts';
import { openApiDocument } from '#lib/server/rest/openapi.ts';
import type { RequestHandler } from './$types';

// Built once: the route answers anyone.
let body: string | undefined;

export const GET: RequestHandler = () => {
	body ??= JSON.stringify(openApiDocument(getConfig().baseUrl, listOperations()));
	return new Response(body, {
		headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=300' }
	});
};
