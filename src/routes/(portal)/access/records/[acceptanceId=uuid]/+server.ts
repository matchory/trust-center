import { error, redirect } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { localizePath } from '#lib/i18n/locale.ts';
import { recordEvent } from '#lib/server/audit/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { headRefused, refuseForeignNavigation } from '#lib/server/delivery/serve.ts';
import { unlessPurged } from '#lib/server/identity/requester.ts';
import { ndaAcceptance, ndaTemplate, ndaTemplateVersion } from '#lib/server/db/schema/index.ts';
import { agreementTitles, attachmentDisposition, recordFilename } from '#lib/server/nda/names.ts';
import { clientIp, limiterAddress } from '#lib/server/http/client-ip.ts';
import { STORED_BYTES_CSP } from '#lib/server/http/stored-bytes.ts';
import { consumeRateLimit, rateLimitKey } from '#lib/server/ratelimit.ts';
import { getStorage, StorageObjectNotFound } from '#lib/server/storage/index.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	refuseForeignNavigation(event);
	const { params, request, locals } = event;

	const db = getDb();
	const ip = clientIp(event);

	const limited = await consumeRateLimit(db, {
		key: rateLimitKey('download:ip', limiterAddress(ip)),
		limit: 120,
		windowSeconds: 3600
	});
	if (!limited.allowed) {
		event.setHeaders({ 'retry-after': String(limited.retryAfterSeconds) });
		error(429, 'Too many requests');
	}

	const requester = locals.requester;
	if (!requester) error(404, 'Not found');

	const [row] = await db
		.select({
			id: ndaAcceptance.id,
			storageKey: ndaAcceptance.recordPdfKey,
			templateId: ndaTemplate.id,
			slug: ndaTemplate.slug,
			version: ndaTemplateVersion.version
		})
		.from(ndaAcceptance)
		.innerJoin(ndaTemplateVersion, eq(ndaTemplateVersion.id, ndaAcceptance.versionId))
		.innerJoin(ndaTemplate, eq(ndaTemplate.id, ndaTemplateVersion.templateId))
		.where(
			and(eq(ndaAcceptance.id, params.acceptanceId), eq(ndaAcceptance.requesterId, requester.id))
		)
		.limit(1);

	if (!row) error(404, 'Not found');
	// Not drawn yet, which that page says.
	if (!row.storageKey) redirect(303, localizePath('/access', locals.locale));

	const storage = getStorage();
	let body: ReadableStream<Uint8Array>;
	let size: number;

	try {
		const stat = await storage.stat(row.storageKey);
		if (!stat) error(404, 'Not found');
		size = stat.size;
		body = await storage.stream(row.storageKey);
	} catch (cause) {
		if (cause instanceof StorageObjectNotFound) error(404, 'Not found');
		throw cause;
	}

	const title = (await agreementTitles(db, [row.templateId], locals.locale)).get(row.templateId)!;
	const filename = recordFilename(title, row.version, locals.locale);

	const recorded = await unlessPurged(db, requester.id, async (tx) => {
		await recordEvent(tx, {
			action: 'nda_record.downloaded',
			actor: { type: 'requester', id: requester.id },
			subjectType: 'nda_acceptance',
			subjectId: row.id,
			ip: ip ?? undefined,
			ua: request.headers.get('user-agent') ?? undefined,
			meta: { slug: row.slug, version: row.version }
		});
		return true;
	});

	if (!recorded) {
		await body.cancel();
		error(404, 'Not found');
	}

	return new Response(body, {
		headers: {
			'content-type': 'application/pdf',
			'content-length': String(size),
			'content-disposition': attachmentDisposition(filename),
			'cache-control': 'no-store',
			'x-content-type-options': 'nosniff',
			'content-security-policy': STORED_BYTES_CSP
		}
	});
};

export const HEAD: RequestHandler = headRefused;
