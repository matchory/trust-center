import { error, redirect, type RequestEvent } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listPortalDocuments } from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import {
	bundlePublicDocuments,
	claimPublicPackSlot,
	publicPackFiles
} from '#lib/server/delivery/bundle.ts';
import { fileResponse } from '#lib/server/delivery/serve.ts';
import { heldBody } from '#lib/server/delivery/slots.ts';
import { clientIp, limiterAddress } from '#lib/server/http/client-ip.ts';
import { consumeRateLimit, rateLimitKey } from '#lib/server/ratelimit.ts';
import type { RequestHandler } from './$types';

/** POST only: scanners and link previews follow links, and each would be logged as downloads. */
export const POST: RequestHandler = async (event) => {
	const { locals, request } = event;
	const db = getDb();
	const ip = clientIp(event);
	const fileIds = await packFileIds(event, ip);

	const release = claimPublicPackSlot();
	if (!release) {
		// A named page, never a path from the form: that would be an open redirect.
		const from = (await request.formData().catch(() => null))?.get('from');
		const back = from === 'documents' ? '/documents' : '/';
		redirect(303, `${localizePath(back, locals.locale)}?pack=busy`);
	}

	let bundle;
	try {
		bundle = await bundlePublicDocuments(db, {
			fileIds,
			ip,
			ua: request.headers.get('user-agent')
		});
	} finally {
		if (!bundle) release();
	}
	if (!bundle) error(404, 'Not found');

	return fileResponse(
		{ contentType: 'application/zip', filename: bundle.filename },
		{ body: heldBody(bundle.bytes, release), contentLength: bundle.bytes.byteLength }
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
