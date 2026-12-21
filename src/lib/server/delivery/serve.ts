import { randomBytes } from 'node:crypto';
import { error, redirect, type RequestEvent } from '@sveltejs/kit';
import { and, eq, inArray } from 'drizzle-orm';
import { mayDownload } from '../access/grants';
import { recordEvent } from '../audit';
import { getDb } from '../db/instance';
import { document, documentFile } from '../db/schema';
import { getConfig } from '../config';
import { clientIp, limiterAddress } from '../http/client-ip';
import { STORED_BYTES_CSP } from '../http/stored-bytes';
import { consumeRateLimit, rateLimitKey } from '../ratelimit';
import { getStorage, StorageObjectNotFound } from '../storage';
import { withSpan } from '../telemetry';
import { loadPdfWithinBounds, pdfInflatedMax, PdfInflationRefused } from '../pdf/inflation';
import { heldBody, slotPool } from './slots';
import { stampPdf } from './watermark';
import { m } from '../../paraglide/messages.js';
import { assertIsLocale } from '../../paraglide/runtime.js';
import { localizePath } from '../../i18n/locale';
import type { DocumentTier } from '../../content-types';
import { isUuid } from '../../uuid';
import type { Db } from '../db';
import { publishedDocument } from '../content/documents';

/**
 * The tiers the gated routes declare — the single download and "Download all"
 * alike, named once so the two cannot drift. Both gated tiers, explicitly,
 * rather than "everything that is not public": adding a tier here is a
 * decision about what a requester session may reach, not a refactor.
 */
export const GATED_TIERS = ['request', 'nda'] as const satisfies readonly DocumentTier[];

/**
 * How many watermarked single downloads one process reads, stamps and sends at
 * once. Each buffers the stored file and builds a stamped copy beside it, which
 * for a large PDF is seconds of CPU and hundreds of megabytes (`MAX_PDF_PAGES`
 * in docs/self-hosting.md), and the hourly rate limit bounds how many a person
 * asks for, not how many arrive together.
 * Per process for `BUNDLE_CONCURRENCY`'s reason: memory is per process. Past
 * it the answer is 503 with a short Retry-After, as stamping takes seconds.
 *
 * Held for the read and the stamp only, unlike a bundle's slot: the slots are
 * shared by every requester, and one held until the body was read let a single
 * person keep all four with downloads they never read. The send deadline of
 * `heldBody` is what bounds a reader that stalls.
 */
export const STAMP_CONCURRENCY = 4;
const STAMP_RETRY_AFTER_SECONDS = 10;
export const claimStampSlot = slotPool(STAMP_CONCURRENCY);

/**
 * The single mediated path out of storage (spec §6.5). Everything a caller can
 * influence is a file id; the storage key never appears in a URL, a response
 * header, or the HTML.
 *
 * One implementation, two routes, because the two tiers must live at different
 * *paths* — not merely take different branches:
 *
 *   public   — `/api/documents/{fileId}`, streamed untouched, no session
 *   request  — `/{locale}/access/documents/{fileId}`, buffered and watermarked
 *              per recipient, requires a live grant
 *
 * The gated route sits inside `/{locale}/access` because that is the path the
 * requester cookie is scoped to. A gated download served from `/api/...` could
 * never be authorized: the browser would not send the cookie, so every request
 * would arrive anonymous. Widening the cookie to `Path=/` is the alternative,
 * and it would cost the portal its "public pages set no cookies" guarantee and
 * make every public response vary by cookie.
 *
 * `tiers` is the caller's declaration of which files this route serves, applied
 * as a membership test in the query — a file of any other tier is simply not
 * found, because adding a tier must not widen access by omission. `gated` is
 * the caller's declaration of the *policy*, stated rather than inferred from
 * that list: a mode derived from which tiers happen to be named is one a future
 * caller can change by accident.
 */
export async function serveDocumentFile(
	event: RequestEvent<{ fileId: string }>,
	route: { tiers: readonly DocumentTier[]; gated: boolean }
): Promise<Response> {
	const { tiers, gated } = route;
	const { params, request, locals } = event;

	// `params.fileId` is a uuid: both routes are declared `[fileId=uuid]`, so a
	// malformed id never reaches here and answers 404 like an unknown one.
	const db = getDb();
	const ip = clientIp(event);

	// A missing client address falls back to a shared bucket rather than
	// skipping the check.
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

	if (gated) {
		// A 404 rather than a 403: an unauthorized caller learns nothing about
		// whether this file id exists.
		if (!requester) error(404, 'Not found');

		// Claimed before the file is read: the read buffers the whole object and
		// the stamp builds a second copy, which is the peak the slot bounds.
		const release = claimStampSlot();
		if (!release) {
			event.setHeaders({ 'retry-after': String(STAMP_RETRY_AFTER_SECONDS) });
			error(503, 'Busy');
		}

		let file: DeliveredFile | null;
		try {
			file = await deliverGatedFile(db, {
				fileId: params.fileId,
				requester,
				locale: locals.locale,
				tiers
			});
		} finally {
			release();
		}
		if (!file) error(404, 'Not found');

		await recordDownload(db, file, {
			requesterId: requester.id,
			ip,
			ua: request.headers.get('user-agent'),
			watermarked: true
		});

		return fileResponse(file, {
			// Through `heldBody` for its send deadline, with no slot left to free.
			body: heldBody(file.bytes, () => {}),
			// The *stamped* length. Sending the stored size would truncate
			// every watermarked download at the byte the original ended.
			contentLength: file.bytes.byteLength
		});
	}

	const row = await findFile(db, params.fileId, tiers);
	if (!row) error(404, 'Not found');

	let body: BodyInit;

	try {
		// Spec §7.2's delivery span; see `deliverGatedFile` for why it wraps
		// the storage read. The public tier streams, so here the read is all
		// there is.
		body = await withSpan(
			'document deliver',
			{
				'document.tier': row.tier,
				'document.watermarked': false,
				'document.size_bytes': row.sizeBytes
			},
			async (): Promise<BodyInit> => getStorage().stream(row.storageKey)
		);
	} catch (cause) {
		// A row without its object is an operator problem, not a visitor one.
		if (cause instanceof StorageObjectNotFound) error(404, 'Not found');
		throw cause;
	}

	await recordDownload(
		db,
		{
			fileId: row.fileId,
			documentId: row.documentId,
			audit: {
				locale: row.locale,
				version: row.version,
				sha256: row.sha256,
				// The column is text; the query admitted only a member of `tiers`.
				tier: row.tier as DocumentTier
			}
		},
		{
			requesterId: requester?.id ?? null,
			ip,
			ua: request.headers.get('user-agent'),
			watermarked: false
		}
	);

	return fileResponse(row, { body, contentLength: row.sizeBytes });
}

/**
 * The download routes' answer to HEAD. The framework would otherwise run GET,
 * which records a download that never happened (red-team F-15).
 */
export function headRefused(): Response {
	return new Response(null, { status: 405, headers: { allow: 'GET' } });
}

/**
 * A gated download another site navigated to is sent to `/access` instead: the
 * requester cookie is `SameSite=Lax`, so it would log a download in their name
 * (red-team F-15).
 */
export function refuseForeignNavigation(event: RequestEvent): void {
	const site = event.request.headers.get('sec-fetch-site');
	if (site === 'cross-site' || site === 'same-site') {
		redirect(303, localizePath('/access', event.locals.locale));
	}
}

/** The one header set a download leaves with, single file or bundle. */
export function fileResponse(
	file: { contentType: string; filename: string },
	payload: { body: BodyInit; contentLength: number }
): Response {
	return new Response(payload.body, {
		headers: {
			'content-type': file.contentType,
			'content-length': String(payload.contentLength),
			// `filename*` in RFC 5987 form so non-ASCII titles survive.
			'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
			// Every download is an audited occurrence, so no cache may satisfy
			// one on our behalf. This costs bandwidth and buys the audit trail
			// the product exists to provide.
			'cache-control': 'no-store',
			'x-content-type-options': 'nosniff',
			'content-security-policy': STORED_BYTES_CSP
		}
	});
}

/**
 * The current file of a published document at one of the declared tiers, or
 * nothing. A replaced file was withdrawn, so its old id answers as unknown.
 */
async function findFile(db: Db, fileId: string, tiers: readonly DocumentTier[]) {
	const [row] = await db
		.select({
			fileId: documentFile.id,
			documentId: documentFile.documentId,
			storageKey: documentFile.storageKey,
			filename: documentFile.filename,
			contentType: documentFile.contentType,
			sizeBytes: documentFile.sizeBytes,
			sha256: documentFile.sha256,
			locale: documentFile.locale,
			version: documentFile.version,
			tier: document.tier
		})
		.from(documentFile)
		.innerJoin(document, eq(documentFile.documentId, document.id))
		.where(
			and(
				eq(documentFile.id, fileId),
				eq(documentFile.isCurrent, true),
				publishedDocument(),
				inArray(document.tier, [...tiers])
			)
		)
		.limit(1);

	return row ?? null;
}

/** One gated file, read and stamped for its recipient, not yet recorded. */
export interface DeliveredFile {
	fileId: string;
	documentId: string;
	filename: string;
	contentType: string;
	bytes: Uint8Array;
	/**
	 * What `recordDownload` writes to `meta`: the file's own locale, not the reader's. `deliveryId`
	 * is the random id a stamped copy carries, so a leaked copy leads back to this event.
	 */
	audit: {
		locale: string;
		version: number;
		sha256: string;
		tier: DocumentTier;
		deliveryId?: string;
	};
}

/**
 * Every check a gated download makes, and the watermark, without the audit
 * event. Split from `recordDownload` so "Download all" (spec §6.9) can deliver
 * every file before recording any: a bundle that fails part-way must leave no
 * event for a file nobody received.
 *
 * `null` wherever the gated route answers 404 — a malformed or unknown id, a
 * file that is not published at one of `tiers`, a document this requester's
 * grants do not confer right now, a row whose object is gone. The four are
 * deliberately one answer, as they are on the route.
 *
 * `tiers` is the caller's declaration, as it is for `serveDocumentFile`:
 * applied as a membership test, so a new tier is not served by omission.
 * `locale` is the reader's, and decides the language of the printed notice.
 * `at` is the time stamped on every page; a bundle passes one for all of them.
 */
export async function deliverGatedFile(
	db: Db,
	input: {
		fileId: string;
		requester: NonNullable<App.Locals['requester']>;
		locale: string;
		tiers: readonly DocumentTier[];
		at?: Date;
	}
): Promise<DeliveredFile | null> {
	const { requester } = input;
	if (!isUuid(input.fileId)) return null;

	const row = await findFile(db, input.fileId, input.tiers);
	if (!row) return null;

	const config = getConfig();
	if (!(await mayDownload(db, requester.id, row.documentId, { locales: config.locales })))
		return null;

	let bytes: Uint8Array;
	const deliveryId = randomBytes(16).toString('hex');

	try {
		// Spec §7.2's delivery span. It wraps the storage read as well as the
		// stamping, because on the gated path the read buffers the whole object
		// before `stampPdf` sees a byte — so a span around the stamp alone
		// reports a fast watermark inside a slow request and leaves the gap
		// unexplained. `stampPdf` opens its own span inside this one, and the
		// difference between the two is exactly the buffering.
		//
		// `document.size_bytes` is the stored size, which is what makes a slow
		// read legible; `recipient` is not represented here at all, per §8.
		bytes = await withSpan(
			'document deliver',
			{
				'document.tier': row.tier,
				'document.watermarked': true,
				'document.size_bytes': row.sizeBytes
			},
			async (): Promise<Uint8Array> => {
				// Buffered, because watermarking is not streamable. The bound is
				// MAX_UPLOAD_MB, the same ceiling that admitted the file. Document
				// uploads are PDF-only, so the stamper always applies.
				const stream = await getStorage().stream(row.storageKey);
				const source = new Uint8Array(await new Response(stream).arrayBuffer());
				// The upload's bound again, for files stored before uploads were bounded; the error
				// names the file so an operator knows which to replace.
				try {
					const document = await loadPdfWithinBounds(source, pdfInflatedMax(config.maxUploadBytes));
					return await stampPdf(
						document,
						config.ndaFontDir,
						{
							name: requester.name,
							company: requester.company,
							email: requester.email,
							at: input.at ?? new Date(),
							notice: m.download_confidentiality_notice(
								{},
								{ locale: assertIsLocale(input.locale) }
							)
						},
						deliveryId,
						pdfInflatedMax(config.maxUploadBytes)
					);
				} catch (cause) {
					if (!(cause instanceof PdfInflationRefused)) throw cause;
					throw new Error(
						`Stored file ${row.fileId} is refused for watermarking (${cause.message}); upload it again.`,
						{ cause }
					);
				}
			}
		);
	} catch (cause) {
		// A row without its object is an operator problem, not a visitor one.
		if (cause instanceof StorageObjectNotFound) return null;
		throw cause;
	}

	return {
		fileId: row.fileId,
		documentId: row.documentId,
		filename: row.filename,
		contentType: row.contentType,
		bytes,
		audit: {
			locale: row.locale,
			version: row.version,
			sha256: row.sha256,
			// The column is text; the query admitted only a member of `tiers`.
			tier: row.tier as DocumentTier,
			deliveryId
		}
	};
}

/**
 * One published public-tier file, read whole and untouched, not yet recorded:
 * the public pack's counterpart of `deliverGatedFile`. The tier is fixed here
 * rather than taken from the caller, because there is exactly one tier a
 * request without a session may be handed. `null` wherever the public route
 * answers 404.
 */
export async function deliverPublicFile(db: Db, fileId: string): Promise<DeliveredFile | null> {
	if (!isUuid(fileId)) return null;

	const row = await findFile(db, fileId, ['public']);
	if (!row) return null;

	let bytes: Uint8Array;

	try {
		// The same span as the single public download, buffered here because a
		// file has to be whole before it goes into the archive.
		bytes = await withSpan(
			'document deliver',
			{
				'document.tier': row.tier,
				'document.watermarked': false,
				'document.size_bytes': row.sizeBytes
			},
			async (): Promise<Uint8Array> =>
				new Uint8Array(await new Response(await getStorage().stream(row.storageKey)).arrayBuffer())
		);
	} catch (cause) {
		if (cause instanceof StorageObjectNotFound) return null;
		throw cause;
	}

	return {
		fileId: row.fileId,
		documentId: row.documentId,
		filename: row.filename,
		contentType: row.contentType,
		bytes,
		audit: {
			locale: row.locale,
			version: row.version,
			sha256: row.sha256,
			tier: 'public'
		}
	};
}

/**
 * The `document.downloaded` event for one delivered file. Written before the
 * body is returned so a download cannot complete unrecorded. `meta` carries no
 * personal data: spec §10 confines that to ip, ua, and actor_id.
 */
export async function recordDownload(
	db: Db,
	file: Pick<DeliveredFile, 'fileId' | 'documentId' | 'audit'>,
	ctx: { requesterId: string | null; ip: string | null; ua: string | null; watermarked: boolean }
): Promise<void> {
	await recordEvent(db, {
		action: 'document.downloaded',
		actor: { type: 'requester', id: ctx.requesterId },
		subjectType: 'document_file',
		subjectId: file.fileId,
		ip: ctx.ip ?? undefined,
		ua: ctx.ua ?? undefined,
		meta: {
			documentId: file.documentId,
			locale: file.audit.locale,
			version: file.audit.version,
			sha256: file.audit.sha256,
			tier: file.audit.tier,
			watermarked: ctx.watermarked,
			...(file.audit.deliveryId ? { deliveryId: file.audit.deliveryId } : {})
		}
	});
}
