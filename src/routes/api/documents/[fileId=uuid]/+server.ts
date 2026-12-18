import { headRefused, serveDocumentFile } from '#lib/server/delivery/serve.ts';
import type { RequestHandler } from './$types';

/** Public delivery: streamed untouched, no session, still audited. */
export const GET: RequestHandler = (event) =>
	serveDocumentFile(event, { tiers: ['public'], gated: false });

export const HEAD: RequestHandler = headRefused;
