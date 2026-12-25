import { randomBytes } from 'node:crypto';
import { crc32 } from 'node:zlib';
import { error, redirect, type RequestEvent } from '@sveltejs/kit';
import { and, eq, inArray } from 'drizzle-orm';
import { mayDownload } from '../access/resolve';
import { recordEvent } from '../audit';
import { unlessPurged } from '../identity/requester';
import { getDb } from '../db/instance';
import { document, documentFile } from '../db/schema';
import { getConfig } from '../config';
import { clientIp, limiterAddress } from '../http/client-ip';
import { STORED_BYTES_CSP } from '../http/stored-bytes';
import { consumeRateLimit, rateLimitKey } from '../ratelimit';
import { getStorage, StorageObjectNotFound } from '../storage';
import { withSpan } from '../telemetry';
import { pdfInflatedMax, PdfInflationRefused } from '../pdf/inflation';
import { runPdfJob } from '../pdf/pool';
import { heldBody, slotPool } from './slots';
import { m } from '../../paraglide/messages.js';
import { assertIsLocale } from '../../paraglide/runtime.js';
import { localizePath } from '../../i18n/locale';
import { GATED_TIERS, type DocumentTier } from '../../content-types';
import { isUuid } from '../../uuid';
import type { Db } from '../db';
import { publishedDocument } from '../content/documents';

export { GATED_TIERS };

/**
 * Per process, because memory is. Held while reading and stamping only: a slot held until the body
 * was read would let one person keep all of them.
 */
export const STAMP_CONCURRENCY = 4;
const STAMP_RETRY_AFTER_SECONDS = 10;
export const claimStampSlot = slotPool(STAMP_CONCURRENCY);

/** The gated route lives under `/{locale}/access` because the requester cookie is scoped there. */
export async function serveDocumentFile(
	event: RequestEvent<{ fileId: string }>,
	route: { tiers: readonly DocumentTier[]; gated: boolean }
): Promise<Response> {
	const { tiers, gated } = route;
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

	if (gated) {
		// 404, not 403: the caller must not learn whether this file exists.
		if (!requester) error(404, 'Not found');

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

		const recorded = await recordDownload(db, file, {
			requesterId: requester.id,
			ip,
			ua: request.headers.get('user-agent'),
			watermarked: true
		});
		if (!recorded) error(404, 'Not found');

		return fileResponse(file, {
			// For its send deadline: the slot is already free.
			body: heldBody(file.bytes),
			// The stamped length: the stored one would truncate the download.
			contentLength: file.bytes.byteLength
		});
	}

	const row = await findFile(db, params.fileId, tiers);
	if (!row) error(404, 'Not found');

	let body: BodyInit;

	try {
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
				tier: row.tier as DocumentTier
			}
		},
		{
			requesterId: null,
			ip,
			ua: request.headers.get('user-agent'),
			watermarked: false
		}
	);

	return fileResponse(row, { body, contentLength: row.sizeBytes });
}

/** The framework would otherwise answer HEAD by running GET, which records a download. */
export function headRefused(): Response {
	return new Response(null, { status: 405, headers: { allow: 'GET' } });
}

/** The cookie is `SameSite=Lax`, so another site's link would log a download in the requester's name. */
export function refuseForeignNavigation(event: RequestEvent): void {
	const site = event.request.headers.get('sec-fetch-site');
	if (site === 'cross-site' || site === 'same-site') {
		redirect(303, localizePath('/access', event.locals.locale));
	}
}

export function fileResponse(
	file: { contentType: string; filename: string },
	payload: { body: BodyInit; contentLength: number }
): Response {
	return new Response(payload.body, {
		headers: {
			'content-type': file.contentType,
			'content-length': String(payload.contentLength),
			'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.filename)}`,
			// Every download is audited, so no cache may answer one.
			'cache-control': 'no-store',
			'x-content-type-options': 'nosniff',
			'content-security-policy': STORED_BYTES_CSP
		}
	});
}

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

export interface DeliveredFile {
	fileId: string;
	documentId: string;
	filename: string;
	contentType: string;
	bytes: Uint8Array;
	audit: {
		locale: string;
		version: number;
		sha256: string;
		tier: DocumentTier;
		deliveryId?: string;
	};
}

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
		bytes = await withSpan(
			'document deliver',
			{
				'document.tier': row.tier,
				'document.watermarked': true,
				'document.size_bytes': row.sizeBytes
			},
			async (): Promise<Uint8Array> => {
				const stream = await getStorage().stream(row.storageKey);
				const source = new Uint8Array(await new Response(stream).arrayBuffer());
				try {
					return await withSpan('document watermark', {}, async (span) => {
						const stamped = await runPdfJob(
							{
								kind: 'stamp',
								source,
								fontDir: config.ndaFontDir,
								recipient: {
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
								maxInflatedBytes: pdfInflatedMax(config.maxUploadBytes)
							},
							{ transfer: [source.buffer] }
						);
						// Nothing of the recipient: erasure cannot reach telemetry.
						span.setAttributes({
							'document.pages': stamped.pages,
							'document.queued_ms': Math.round(stamped.queuedMs)
						});
						return stamped.bytes;
					});
				} catch (cause) {
					const refused = cause instanceof PdfInflationRefused;
					// The request's own log line carries no message, so it cannot name the file.
					console.error(
						JSON.stringify({
							level: 'error',
							scope: 'delivery',
							message: 'a stored file could not be watermarked',
							fileId: row.fileId,
							reason: cause instanceof Error ? cause.message : String(cause)
						})
					);
					if (!refused) throw cause;
					throw new Error(
						`Stored file ${row.fileId} is refused for watermarking (${cause.message}); upload it again.`,
						{ cause }
					);
				}
			}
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
			tier: row.tier as DocumentTier,
			deliveryId
		}
	};
}

export interface PublicFile extends Omit<DeliveredFile, 'bytes'> {
	size: number;
	crc32: number;
	open(): Promise<ReadableStream<Uint8Array>>;
}

/** Read through once, so a file that cannot be sent is known before anything is recorded or sent. */
export async function checkPublicFile(db: Db, fileId: string): Promise<PublicFile | null> {
	if (!isUuid(fileId)) return null;

	const row = await findFile(db, fileId, ['public']);
	if (!row) return null;

	const open = () => getStorage().stream(row.storageKey);
	let size = 0;
	let checksum = 0;

	try {
		await withSpan(
			'document deliver',
			{
				'document.tier': row.tier,
				'document.watermarked': false,
				'document.size_bytes': row.sizeBytes
			},
			async () => {
				for await (const chunk of await open()) {
					size += chunk.byteLength;
					checksum = crc32(chunk, checksum);
				}
			}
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
		size,
		crc32: checksum,
		open,
		audit: {
			locale: row.locale,
			version: row.version,
			sha256: row.sha256,
			tier: 'public'
		}
	};
}

/** Call before returning the body, so no download goes unrecorded; on `false`, return none. */
export async function recordDownload(
	db: Db,
	file: Pick<DeliveredFile, 'fileId' | 'documentId' | 'audit'>,
	ctx: { requesterId: string | null; ip: string | null; ua: string | null; watermarked: boolean }
): Promise<boolean> {
	const record = async (tx: Db): Promise<boolean> => {
		await recordEvent(tx, {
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
		return true;
	};
	if (!ctx.requesterId) return record(db);

	return (await unlessPurged(db, ctx.requesterId, record)) ?? false;
}
