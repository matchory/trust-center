import { error, redirect, type RequestEvent } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getBranding } from '#lib/server/content/branding.ts';
import { listPortalDocuments } from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import {
	archiveBody,
	archiveName,
	bundlePublicDocuments,
	claimPublicPackSlot,
	publicPackFiles
} from '#lib/server/delivery/bundle.ts';
import { fileResponse } from '#lib/server/delivery/serve.ts';
import { clientIp, limiterAddress } from '#lib/server/http/client-ip.ts';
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
	const fileIds = await packFileIds(event, ip);

	// As for "Download all": claimed last, and a busy server sends the visitor
	// back to the page that offered the link, which says what to do instead.
	// From the public pack's own pool, so anonymous traffic never takes a slot a
	// requester's bundle needs.
	const release = claimPublicPackSlot();
	if (!release) redirect(303, `${localizePath('/', locals.locale)}?pack=busy`);

	// The slot goes back here only when there is no archive to send. One that
	// was built keeps it until the response has been read or given up, inside
	// `archiveBody`: anyone can ask for the pack and not read the answer.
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
		{ body: archiveBody(bundle.bytes, release), contentLength: bundle.bytes.byteLength }
	);
};

/**
 * Without this, SvelteKit answers HEAD with GET: the archive would be built and
 * every file recorded as downloaded while no byte left. HEAD meets the same
 * limit and the same 404 and states the download's headers, but builds and
 * records nothing; the length is not known until the archive exists, so it is
 * left out.
 */
export const HEAD: RequestHandler = async (event) => {
	await packFileIds(event, clientIp(event));
	const { organizationName } = await getBranding(getDb());

	return new Response(null, {
		headers: {
			'content-type': 'application/zip',
			'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(archiveName(organizationName, new Date()))}`,
			'cache-control': 'no-store',
			'x-content-type-options': 'nosniff'
		}
	});
};

/**
 * The path, the limit, then the files: shared by GET and HEAD so the two
 * answer 429 and 404 alike.
 *
 * The root layout redirects an unprefixed page to its locale, but a layout
 * load never runs for an endpoint, and the hooks hand an unprefixed path a
 * negotiated locale. So `/documents/pack` is refused here: served, it would
 * sit outside the path `robots.txt` disallows and vary by `Accept-Language`
 * without saying so.
 *
 * Reachable by anyone, and one request reads every public file into memory,
 * so it is limited per address before any work, in its own bucket: the single
 * download's allowance is not spent on it, and every file in it is still
 * audited. A missing address shares a bucket rather than skipping the check,
 * and an IPv6 address is counted by its /64: keyed on the exact address, one
 * subscriber has as many allowances as addresses.
 */
async function packFileIds(event: RequestEvent, ip: string | null): Promise<string[]> {
	if (event.locals.pathLocale === null) error(404, 'Not found');

	const db = getDb();
	const limited = await consumeRateLimit(db, {
		key: rateLimitKey('public-pack:ip', ip ? limiterAddress(ip) : 'unknown'),
		limit: 10,
		windowSeconds: 3600
	});
	if (!limited.allowed) error(429, 'Too many requests');

	const categories = await listPortalDocuments(db, {
		locale: event.locals.locale,
		defaultLocale: getConfig().defaultLocale
	});
	const fileIds = publicPackFiles(categories).map((file) => file.id);
	if (fileIds.length === 0) error(404, 'Not found');
	return fileIds;
}
