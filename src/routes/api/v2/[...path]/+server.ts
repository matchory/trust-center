import { handleRest } from '#lib/server/rest/handle.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = handleRest;
export const POST: RequestHandler = handleRest;
export const PUT: RequestHandler = handleRest;
export const DELETE: RequestHandler = handleRest;
