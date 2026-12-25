import { error, redirect } from '@sveltejs/kit';
import { localizePath } from '#lib/i18n/locale.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { resolveAccess } from '#lib/server/access/resolve.ts';
import { grantedDocumentList, readyFileIds } from '#lib/server/access/your-documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { bundleReadyDocuments, claimBundleSlot } from '#lib/server/delivery/bundle.ts';
import {
	fileResponse,
	GATED_TIERS,
	headRefused,
	refuseForeignNavigation
} from '#lib/server/delivery/serve.ts';
import { heldBody } from '#lib/server/delivery/slots.ts';
import { clientIp, limiterAddress } from '#lib/server/http/client-ip.ts';
import { consumeRateLimit, rateLimitKey } from '#lib/server/ratelimit.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	const { locals, request } = event;

	refuseForeignNavigation(event);

	const back = localizePath('/access', locals.locale);
	// Before the limits: a refused start builds nothing, so it spends none of the hour's archives.
	if (locals.requester && claimBundleSlot.holds(locals.requester.id)) {
		redirect(303, `${back}?bundle=running`);
	}

	const db = getDb();
	const ip = clientIp(event);

	// Before the session check, so an anonymous caller spends only its own address's allowance.
	const limited = await consumeRateLimit(db, {
		key: rateLimitKey('download-all:ip', limiterAddress(ip)),
		limit: 10,
		windowSeconds: 3600
	});
	if (!limited.allowed) {
		event.setHeaders({ 'retry-after': String(limited.retryAfterSeconds) });
		error(429, 'Too many requests');
	}

	const requester = locals.requester;
	if (!requester) error(404, 'Not found');

	const perRequester = await consumeRateLimit(db, {
		key: rateLimitKey('download-all:requester', requester.id),
		limit: 10,
		windowSeconds: 3600
	});
	if (!perRequester.allowed) {
		event.setHeaders({ 'retry-after': String(perRequester.retryAfterSeconds) });
		error(429, 'Too many requests');
	}

	const access = await resolveAccess(db, requester.id, { locales: getConfig().locales });
	const { documents } = await grantedDocumentList(db, access, { locale: locals.locale });
	const fileIds = readyFileIds(documents);

	if (fileIds.length < 2) error(404, 'Not found');

	// Claimed last, so nothing that answers 404 holds a slot; `heldBody` releases it once the
	// response has been read or dropped.
	const release = claimBundleSlot(requester.id);
	if (!release) {
		redirect(303, `${back}?bundle=${claimBundleSlot.holds(requester.id) ? 'running' : 'busy'}`);
	}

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
		{ body: heldBody(bundle.bytes, release), contentLength: bundle.bytes.byteLength }
	);
};

export const HEAD: RequestHandler = headRefused;
