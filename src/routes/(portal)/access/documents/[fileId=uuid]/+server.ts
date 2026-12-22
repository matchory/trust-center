import {
	GATED_TIERS,
	headRefused,
	refuseForeignNavigation,
	serveDocumentFile
} from '#lib/server/delivery/serve.ts';
import type { RequestHandler } from './$types';

/** The layout's guard does not run for endpoints: this is the only authorization. */
export const GET: RequestHandler = (event) => {
	refuseForeignNavigation(event);
	return serveDocumentFile(event, { tiers: GATED_TIERS, gated: true });
};

export const HEAD: RequestHandler = headRefused;
