import { error } from '@sveltejs/kit';
import { grantedDocumentList, readyFileIds } from '$lib/server/access/your-documents';
import { getConfig } from '$lib/server/config';
import { getDb } from '$lib/server/db/instance';
import { bundleReadyDocuments } from '$lib/server/delivery/bundle';
import { clientIp } from '$lib/server/http/client-ip';
import { consumeRateLimit, rateLimitKey } from '$lib/server/ratelimit';
import type { RequestHandler } from './$types';

/**
 * "Download all" (spec §6.9): every document `/access` offers for download, in
 * one archive. Under `/{locale}/access` for the same reason as the single
 * download beside it: that is the path the requester cookie is scoped to.
 *
 * A static segment beside `[fileId]`; SvelteKit ranks a static segment above
 * a parameter, and `all` could never be a file id anyway — ids are uuids, and
 * the single route answers 404 for anything else.
 *
 * As there, the subtree's layout guard does not run for an endpoint, so the
 * checks here — and the per-file ones inside `bundleReadyDocuments` — are the
 * only authorization there is.
 */
export const GET: RequestHandler = async (event) => {
	const { locals, request } = event;
	const db = getDb();
	const ip = clientIp(event);

	// Its own bucket, and a small one: one request here does the work of many
	// single downloads. A missing client address shares a bucket rather than
	// skipping the check.
	const limited = await consumeRateLimit(db, {
		key: rateLimitKey('download-all:ip', ip ?? 'unknown'),
		limit: 10,
		windowSeconds: 3600
	});
	if (!limited.allowed) error(429, 'Too many requests');

	const requester = locals.requester;
	if (!requester) error(404, 'Not found');

	// The same list the page drew its links from, so the archive holds what the
	// page offered and nothing else.
	const { documents } = await grantedDocumentList(db, requester.id, {
		locale: locals.locale,
		locales: getConfig().locales
	});
	const fileIds = readyFileIds(documents);

	// The page offers this only from two; one file is the single download.
	if (fileIds.length < 2) error(404, 'Not found');

	const bundle = await bundleReadyDocuments(db, {
		requester,
		locale: locals.locale,
		fileIds,
		// Both gated tiers, named as the single route names them: a new tier is
		// not served by omission.
		tiers: ['request', 'nda'],
		ip,
		ua: request.headers.get('user-agent')
	});
	if (!bundle) error(404, 'Not found');

	return new Response(bundle.bytes as Uint8Array<ArrayBuffer>, {
		headers: {
			'content-type': 'application/zip',
			'content-length': String(bundle.bytes.byteLength),
			'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(bundle.filename)}`,
			// Every file in it is an audited download; no cache may answer for one.
			'cache-control': 'no-store',
			'x-content-type-options': 'nosniff'
		}
	});
};
