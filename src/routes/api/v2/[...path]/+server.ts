import { handleRest } from '#lib/server/rest/handle.ts';
import type { RequestHandler } from './$types';

/**
 * The REST API, every path below `/api/v2` (`handleRest`). One route rather
 * than one per resource, so the bindings in `rest/bindings.ts` are the only
 * list of what is served; a method the route does not export is the
 * framework's 405.
 */
export const GET: RequestHandler = handleRest;
export const POST: RequestHandler = handleRest;
export const PUT: RequestHandler = handleRest;
export const DELETE: RequestHandler = handleRest;
