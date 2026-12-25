import { error, type RequestEvent } from '@sveltejs/kit';
import { getConfig } from '#lib/server/config/index.ts';
import { listPortalDocuments } from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { packPublicDocuments, publicPackFiles } from '#lib/server/delivery/bundle.ts';
import { fileResponse } from '#lib/server/delivery/serve.ts';
import { clientIp, limiterAddress } from '#lib/server/http/client-ip.ts';
import { consumeRateLimit, rateLimitKey } from '#lib/server/ratelimit.ts';
import type { RequestHandler } from './$types';

/** POST only: scanners and link previews follow links, and each would be logged as downloads. */
export const POST: RequestHandler = async (event) => {
	const { request } = event;
	const db = getDb();
	const ip = clientIp(event);
	const fileIds = await packFileIds(event, ip);

	const pack = await packPublicDocuments(db, {
		fileIds,
		ip,
		ua: request.headers.get('user-agent')
	});
	if (!pack) error(404, 'Not found');

	return fileResponse(
		{ contentType: 'application/zip', filename: pack.filename },
		{ body: pack.body, contentLength: pack.size }
	);
};

const notAllowed: RequestHandler = () =>
	new Response(null, { status: 405, headers: { allow: 'POST' } });

export const GET = notAllowed;
export const HEAD = notAllowed;

// No layout load runs for an endpoint, so an unprefixed path is refused here: served, it would vary
// by `Accept-Language`.
async function packFileIds(event: RequestEvent, ip: string | null): Promise<string[]> {
	if (event.locals.pathLocale === null) error(404, 'Not found');

	const db = getDb();
	const limited = await consumeRateLimit(db, {
		key: rateLimitKey('public-pack:ip', limiterAddress(ip)),
		limit: 10,
		windowSeconds: 3600
	});
	if (!limited.allowed) {
		event.setHeaders({ 'retry-after': String(limited.retryAfterSeconds) });
		error(429, 'Too many requests');
	}

	const categories = await listPortalDocuments(db, {
		locale: event.locals.locale,
		defaultLocale: getConfig().defaultLocale
	});
	const fileIds = publicPackFiles(categories).map((file) => file.id);
	if (fileIds.length === 0) error(404, 'Not found');
	return fileIds;
}
