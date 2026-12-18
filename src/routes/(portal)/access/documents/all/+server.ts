import { error, redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { grantedDocumentList, readyFileIds } from '#lib/server/access/your-documents.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { archiveBody, bundleReadyDocuments, claimBundleSlot } from '#lib/server/delivery/bundle.ts';
import { fileResponse, GATED_TIERS, headRefused } from '#lib/server/delivery/serve.ts';
import { clientIp, limiterAddress } from '#lib/server/http/client-ip.ts';
import { consumeRateLimit, rateLimitKey } from '#lib/server/ratelimit.ts';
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

	// A navigation another site started is not the person asking: the
	// requester cookie is `SameSite=Lax`, so a foreign page that sends the
	// browser here would build the archive, record every file as downloaded in
	// the requester's name and spend their allowance (red-team F-15). Sent to
	// the access page instead, where the button is, before any work. Same-site
	// counts as foreign too: a sibling subdomain is not this app. A browser
	// that sends no fetch metadata is let through, as is a typed URL (`none`).
	const site = request.headers.get('sec-fetch-site');
	if (site === 'cross-site' || site === 'same-site') {
		redirect(303, localizePath('/access', locals.locale));
	}

	const db = getDb();
	const ip = clientIp(event);

	// Its own buckets, and small ones: one request here does the work of many
	// single downloads. Three things follow from how they are placed:
	//
	// - The address limit runs before the session check, so an anonymous caller
	//   spends only its own address's allowance; a missing address shares a
	//   bucket rather than skipping the check.
	// - A bundle does not consume the single download's `download:ip`
	//   allowance. Every file in it is still audited, one event each.
	// - Peak memory per request is roughly twice the bundle ceiling: the
	//   stamped files and the archive built beside them.
	const limited = await consumeRateLimit(db, {
		key: rateLimitKey('download-all:ip', limiterAddress(ip)),
		limit: 10,
		windowSeconds: 3600
	});
	if (!limited.allowed) error(429, 'Too many requests');

	const requester = locals.requester;
	if (!requester) error(404, 'Not found');

	// Per person as well, before any work: one requester on many addresses
	// still gets ten bundles an hour.
	const perRequester = await consumeRateLimit(db, {
		key: rateLimitKey('download-all:requester', requester.id),
		limit: 10,
		windowSeconds: 3600
	});
	if (!perRequester.allowed) error(429, 'Too many requests');

	// The same list the page drew its links from, so the archive holds what the
	// page offered and nothing else.
	const { documents } = await grantedDocumentList(db, requester.id, {
		locale: locals.locale,
		locales: getConfig().locales
	});
	const fileIds = readyFileIds(documents);

	// The page offers this only from two; one file is the single download.
	if (fileIds.length < 2) error(404, 'Not found');

	// Claimed last, so nothing that answers 404 holds a slot, and kept until
	// the response has been read or given up (`archiveBody`): the archive is in
	// memory for that long, and the slot is what bounds how many are. Busy is a
	// redirect back to the page rather than a 503, because the link is a plain
	// navigation and a status page would leave the person on a screen that
	// cannot say what to do next; the page can.
	const release = claimBundleSlot();
	if (!release) redirect(303, `${localizePath('/access', locals.locale)}?bundle=busy`);

	let bundle;
	try {
		bundle = await bundleReadyDocuments(db, {
			requester,
			locale: locals.locale,
			fileIds,
			tiers: GATED_TIERS,
			ip,
			ua: request.headers.get('user-agent')
		});
	} finally {
		if (!bundle) release();
	}
	if (!bundle) error(404, 'Not found');

	return fileResponse(
		{ contentType: 'application/zip', filename: bundle.filename },
		{ body: archiveBody(bundle.bytes, release), contentLength: bundle.bytes.byteLength }
	);
};

export const HEAD: RequestHandler = headRefused;
