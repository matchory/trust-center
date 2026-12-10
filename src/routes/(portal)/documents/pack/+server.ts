import { error, redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listPortalDocuments } from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import {
	bundlePublicDocuments,
	claimBundleSlot,
	publicPackFiles
} from '#lib/server/delivery/bundle.ts';
import { fileResponse } from '#lib/server/delivery/serve.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { consumeRateLimit, rateLimitKey } from '#lib/server/ratelimit.ts';
import type { RequestHandler } from './$types';

/**
 * The public pack: every public document's file for the locale in one archive.
 * Public, so not under `/access` and with no session; locale-prefixed like the
 * documents page it sits under, because which file a document offers depends
 * on the locale. The archive is built for this response and recorded per file,
 * so `fileResponse` marks it `no-store`: a cache that answered for us would
 * hand out downloads the log never saw.
 */
export const GET: RequestHandler = async (event) => {
	const { locals, request } = event;
	const db = getDb();
	const ip = clientIp(event);

	// Reachable by anyone, and one request reads every public file into memory,
	// so it is limited per address before any work, in its own bucket: the
	// single download's allowance is not spent on it, and every file in it is
	// still audited. A missing address shares a bucket rather than skipping the
	// check.
	const limited = await consumeRateLimit(db, {
		key: rateLimitKey('public-pack:ip', ip ?? 'unknown'),
		limit: 10,
		windowSeconds: 3600
	});
	if (!limited.allowed) error(429, 'Too many requests');

	const categories = await listPortalDocuments(db, {
		locale: locals.locale,
		defaultLocale: getConfig().defaultLocale
	});
	const fileIds = publicPackFiles(categories).map((file) => file.id);
	if (fileIds.length === 0) error(404, 'Not found');

	// As for "Download all": claimed last, released once the archive is built,
	// and a busy server sends the visitor back to the page that offered the
	// link, which says what to do instead.
	const release = claimBundleSlot();
	if (!release) redirect(303, `${localizePath('/', locals.locale)}?pack=busy`);

	let bundle;
	try {
		bundle = await bundlePublicDocuments(db, {
			fileIds,
			ip,
			ua: request.headers.get('user-agent')
		});
	} finally {
		release();
	}
	if (!bundle) error(404, 'Not found');

	return fileResponse(
		{ contentType: 'application/zip', filename: bundle.filename },
		{ body: bundle.bytes as Uint8Array<ArrayBuffer>, contentLength: bundle.bytes.byteLength }
	);
};
