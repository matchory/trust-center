import { error, redirect } from '@sveltejs/kit';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { AuthorizeError, validateAuthorizeRequest } from '#lib/server/oauth/authorize.ts';
import type { RequestHandler } from './$types';

/**
 * The authorization endpoint (operations spec §Identity and OAuth). It checks
 * the request, then hands the person to the consent page in the console,
 * whose own guard signs them in first and brings them back. Unprefixed, like
 * every protocol endpoint, because a client builds this URL from metadata.
 */
export const GET: RequestHandler = async ({ url }) => {
	try {
		await validateAuthorizeRequest(getDb(), url.searchParams);
	} catch (cause) {
		if (!(cause instanceof AuthorizeError)) throw cause;
		// Checked against the client's document before it was built (validateAuthorizeRequest).
		if (cause.redirect) redirect(303, cause.redirect, { external: true });
		error(400, `${cause.code}: ${cause.description}`);
	}
	redirect(303, `/${getConfig().defaultLocale}/admin/oauth/consent${url.search}`);
};
