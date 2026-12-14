import { getConfig } from '#lib/server/config/index.ts';
import { listOperations } from '#lib/server/ops/index.ts';
import { openApiDocument } from '#lib/server/rest/openapi.ts';
import type { RequestHandler } from './$types';

/**
 * Unauthenticated: it describes the code, which is public, and a client reads
 * it before it holds a token. Only on a deployment with agents turned on,
 * as every agent path is.
 */
// Built once: the document depends on the registry and the configured origin
// alone, and the route answers anyone, so it must not cost a schema
// conversion per operation on every request.
let body: string | undefined;

export const GET: RequestHandler = () => {
	body ??= JSON.stringify(openApiDocument(getConfig().baseUrl, listOperations()));
	return new Response(body, {
		headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=300' }
	});
};
