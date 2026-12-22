import { error, redirect, type RequestEvent } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listPortalDocuments } from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import {
	archiveBody,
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
 *
 * Asked for by POST, from the home page's or the documents page's form: a scanner, a link preview or a
 * prefetch follows links, and each of those would build an archive and record
 * every file as downloaded by nobody. The form carries no token, so the page
 * stays the same for everyone; the hook's cross-site check holds a forged
 * one, and the route has no ambient authority to forge.
 */
export const POST: RequestHandler = async (event) => {
	const { locals, request } = event;
	const db = getDb();
	const ip = clientIp(event);
	const fileIds = await packFileIds(event, ip);

	// As for "Download all": claimed last, and a busy server sends the visitor
	// back to the page that offered the button, which says what to do instead.
	// From the public pack's own pool, so anonymous traffic never takes a slot a
	// requester's bundle needs.
	const release = claimPublicPackSlot();
	if (!release) {
		// Back to the page whose button was pressed. A named page, never a
		// path from the form, so the answer cannot be sent anywhere else.
		const from = (await request.formData().catch(() => null))?.get('from');
		const back = from === 'documents' ? '/documents' : '/';
		redirect(303, `${localizePath(back, locals.locale)}?pack=busy`);
	}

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
 * GET and HEAD build nothing, record nothing and spend no allowance. Both are
 * named rather than left out, so the refusal is this file's and does not rest
 * on what the framework does with a method a route leaves out (it answers
 * HEAD with GET).
 */
const notAllowed: RequestHandler = () =>
	new Response(null, { status: 405, headers: { allow: 'POST' } });

export const GET = notAllowed;
export const HEAD = notAllowed;

/**
 * The path, the limit, then the files.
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
