import { getConfig } from '#lib/server/config/index.ts';
import { listOperations } from '#lib/server/ops/index.ts';
import { openApiDocument } from '#lib/server/ops/openapi.ts';
import type { RequestHandler } from './$types';

/**
 * Unauthenticated: it describes the code, which is public, and a client reads
 * it before it holds a token. Only on a deployment with agents turned on,
 * as every agent path is.
 */
export const GET: RequestHandler = () =>
	Response.json(openApiDocument(getConfig().baseUrl, listOperations()), {
		headers: { 'cache-control': 'public, max-age=300' }
	});
