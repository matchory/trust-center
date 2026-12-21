import JSZip from 'jszip';
import { getBranding } from '../content/branding';
import { deliverGatedFile, deliverPublicFile, recordDownload, type DeliveredFile } from './serve';
import type { PublicDocumentCategory, PublicDocumentFile } from '../content/documents';
import type { DocumentTier } from '../../content-types';
import type { Db } from '../db';

/**
 * The most a bundle may hold, summed over the stamped files. Every file is
 * buffered — watermarking already buffers each — and the archive is built in
 * memory beside them, so without a ceiling one request could hold the whole
 * catalogue several times over. Past it the bundle is refused and the page's
 * single downloads remain, each bounded by MAX_UPLOAD_MB on its own.
 */
export const BUNDLE_MAX_BYTES = 200 * 1024 * 1024;

/**
 * How many bundles one process holds at once, being built or being sent. A
 * bundle peaks at roughly twice `BUNDLE_MAX_BYTES` while it is built (the files
 * and the archive beside them) and stays at once that until its last byte has
 * left, and the hourly rate limits bound how many a person asks for, not how
 * many arrive together: ten at once held about 4 GB. Per process rather than
 * in Postgres because memory is per process, and a slot held in the database
 * would outlive a process that died holding it.
 *
 * A slot is therefore held from the build to the end of the response
 * (`archiveBody`), not for the build alone: a client that asks and never reads
 * would otherwise keep its archive on the socket with the slot already free
 * for the next one.
 *
 * Two pools, not one. The public pack is reachable by anyone, and in a shared
 * pool anonymous traffic could hold every slot and turn a requester's granted
 * "Download all" into "busy". Two for "Download all" and one for the public
 * pack bound a replica at about 1.2 GB.
 */
export const BUNDLE_CONCURRENCY = 2;
export const PUBLIC_PACK_CONCURRENCY = 1;

/**
 * How much of an archive one read hands over. Small beside the archive, so
 * what sits in the socket's buffer for a client that has stopped reading is
 * this and not the archive.
 */
const SEND_CHUNK_BYTES = 64 * 1024;

/**
 * How long a response may hold its slot: what a 1 Mbit/s line needs for this
 * archive, plus half a minute. About 28 minutes at `BUNDLE_MAX_BYTES`, under a
 * minute and a half for 5 MB. By size rather than one figure for the ceiling,
 * because the public pack has a single slot and every held minute is one in
 * which other visitors are told to try again.
 */
export function sendDeadlineMs(byteLength: number): number {
	return 30_000 + (byteLength / 125_000) * 1000;
}

/**
 * An archive as a response body that keeps `release`'s slot until the archive
 * is out of memory's way: `release` runs once, when the last piece has been
 * handed to the reader, when the reader cancels (adapter-node does when the
 * connection closes), or when `deadlineMs` passes. Pieces are produced only as
 * they are read, so a stalled client stalls the stream rather than filling a
 * buffer.
 *
 * Past the deadline the stream fails and lets go of the archive itself, not
 * only of the slot: a connection that stays open without reading would
 * otherwise keep the bytes for as long as it liked.
 */
export function archiveBody(
	bytes: Uint8Array,
	release: () => void,
	deadlineMs: number = sendDeadlineMs(bytes.byteLength)
): ReadableStream<Uint8Array> {
	let rest: Uint8Array | null = bytes;
	let deadline: ReturnType<typeof setTimeout>;
	const finish = () => {
		clearTimeout(deadline);
		rest = null;
		release();
	};

	return new ReadableStream<Uint8Array>(
		{
			start(controller) {
				deadline = setTimeout(() => {
					finish();
					controller.error(new Error('The archive was not read in time.'));
				}, deadlineMs);
				// A pending download must not keep a stopping process alive.
				deadline.unref();
			},
			pull(controller) {
				if (!rest) return;
				controller.enqueue(rest.subarray(0, SEND_CHUNK_BYTES));
				rest = rest.subarray(SEND_CHUNK_BYTES);
				if (rest.byteLength === 0) {
					controller.close();
					finish();
				}
			},
			cancel: finish
		},
		// Nothing queued ahead of the reader: the last piece is produced when it
		// is asked for, which is what makes "closed" mean "read".
		{ highWaterMark: 0 }
	);
}

/** A per-process counter of slots; each claim's release is idempotent. */
function slotPool(size: number): () => (() => void) | null {
	let building = 0;
	return () => {
		if (building >= size) return null;
		building += 1;
		let released = false;
		return () => {
			if (released) return;
			released = true;
			building -= 1;
		};
	};
}

/**
 * A slot to build and send one "Download all" bundle in, or `null` while
 * `BUNDLE_CONCURRENCY` are held. The returned release is idempotent, so no two
 * paths can free a slot twice.
 */
export const claimBundleSlot = slotPool(BUNDLE_CONCURRENCY);

/** The public pack's own slot, from a pool the gated bundle never shares. */
export const claimPublicPackSlot = slotPool(PUBLIC_PACK_CONCURRENCY);

/**
 * "Download all" (spec §6.9): every ready document in one archive, each
 * delivered exactly as a single download is — the same checks, the same
 * watermark — and each recorded with the same `document.downloaded` event.
 *
 * `at` is stamped on every page and is the archive's modification time. Each
 * file carries its own delivery id, so no two bundles have the same bytes.
 * `maxBytes` exists for tests: the route does not pass it.
 */
export function bundleReadyDocuments(
	db: Db,
	input: {
		requester: NonNullable<App.Locals['requester']>;
		locale: string;
		fileIds: string[];
		tiers: readonly DocumentTier[];
		ip: string | null;
		ua: string | null;
		at?: Date;
		maxBytes?: number;
	}
): Promise<{ filename: string; bytes: Uint8Array } | null> {
	const at = input.at ?? new Date();
	return buildBundle(db, {
		fileIds: input.fileIds,
		deliver: (fileId) =>
			deliverGatedFile(db, {
				fileId,
				requester: input.requester,
				locale: input.locale,
				tiers: input.tiers,
				at
			}),
		record: {
			requesterId: input.requester.id,
			ip: input.ip,
			ua: input.ua,
			watermarked: true
		},
		at,
		maxBytes: input.maxBytes
	});
}

/**
 * The public pack: every public document's current file for the locale in one
 * archive, the public-tier sibling of "Download all". Untouched, as the single
 * public download is, and recorded the same way: one `document.downloaded`
 * event per file, with no requester. `fileIds` comes from `publicPackFiles`.
 */
export function bundlePublicDocuments(
	db: Db,
	input: { fileIds: string[]; ip: string | null; ua: string | null; at?: Date; maxBytes?: number }
): Promise<{ filename: string; bytes: Uint8Array } | null> {
	return buildBundle(db, {
		fileIds: input.fileIds,
		deliver: (fileId) => deliverPublicFile(db, fileId),
		record: { requesterId: null, ip: input.ip, ua: input.ua, watermarked: false },
		at: input.at ?? new Date(),
		maxBytes: input.maxBytes
	});
}

/**
 * The files the public pack holds, from the documents page's own list (built on
 * `portalDocument()`): each public document with a file for the locale, the
 * same file its "Download PDF" link serves. The home page reads this to decide
 * whether to offer the pack, and the route to build it, so the two agree.
 */
export function publicPackFiles(
	categories: readonly PublicDocumentCategory[]
): PublicDocumentFile[] {
	return categories.flatMap((category) =>
		category.documents.flatMap((item) => (item.tier === 'public' && item.file ? [item.file] : []))
	);
}

/**
 * Both bundles, all or nothing. Every file is delivered before any event is
 * written; if one cannot be (access lapsed, the file was unpublished, its
 * object is gone, the ceiling is passed), the answer is `null` and nothing is
 * recorded, so the log never shows a download nobody received and nobody
 * receives part of a bundle.
 *
 * The events are written after the archive is built and before it is returned,
 * in one transaction: if writing any of them throws, none is kept, the error
 * propagates and the response fails — so the log never holds part of a bundle
 * either, and nothing is delivered unrecorded.
 */
async function buildBundle(
	db: Db,
	input: {
		fileIds: string[];
		deliver: (fileId: string) => Promise<DeliveredFile | null>;
		record: {
			requesterId: string | null;
			ip: string | null;
			ua: string | null;
			watermarked: boolean;
		};
		at: Date;
		maxBytes?: number;
	}
): Promise<{ filename: string; bytes: Uint8Array } | null> {
	const { at } = input;
	const maxBytes = input.maxBytes ?? BUNDLE_MAX_BYTES;
	const delivered: DeliveredFile[] = [];
	let total = 0;

	// One at a time, so a bundle that passes the ceiling stops holding files as
	// soon as it does rather than after all of them are in memory.
	for (const fileId of input.fileIds) {
		const file = await input.deliver(fileId);
		if (!file) return null;

		total += file.bytes.byteLength;
		if (total > maxBytes) return null;

		delivered.push(file);
	}

	const names = entryNames(delivered.map((file) => file.filename));
	const zip = new JSZip();
	delivered.forEach((file, index) => {
		// Stored, not deflated: a PDF's streams are already compressed, and a
		// second pass costs CPU for a few bytes.
		zip.file(names[index]!, file.bytes, { date: at, compression: 'STORE' });
	});

	const bytes = await zip.generateAsync({ type: 'uint8array' });
	const filename = archiveName((await getBranding(db)).organizationName, at);

	await db.transaction(async (tx) => {
		for (const file of delivered) {
			await recordDownload(tx, file, input.record);
		}
	});

	return { filename, bytes };
}

const FALLBACK_ENTRY = 'document.pdf';

/**
 * One safe, distinct entry name per file. A stored filename is whatever an
 * operator uploaded, and an archive entry is a path an unzip tool will write:
 * so only the last path segment survives; control and format characters go
 * (C0, C1, and bidirectional overrides that make `fdp.exe` read as `exe.pdf`);
 * leading dots go (no hidden files, no `..`) and trailing dots and spaces,
 * which Windows drops on its own; the stem is cut so the name stays within
 * `MAX_ENTRY`; and a name left empty becomes `document.pdf`.
 *
 * Names are NFC-normalised and compared without case, because the archive is
 * unpacked on file systems that do either, and a later duplicate gets ` (2)`,
 * ` (3)` before its extension.
 */
export function entryNames(filenames: readonly string[]): string[] {
	const taken = new Set<string>();

	return filenames.map((raw) => {
		const base = safeBasename(raw);
		const dot = base.lastIndexOf('.');
		const stem = dot > 0 ? base.slice(0, dot) : base;
		const extension = dot > 0 ? base.slice(dot) : '';

		let name = base;
		for (let count = 2; taken.has(name.toLowerCase()); count++) {
			const suffix = ` (${count})`;
			name = `${cutToBytes(stem, MAX_ENTRY - byteLength(extension) - suffix.length)}${suffix}${extension}`;
		}

		taken.add(name.toLowerCase());
		return name;
	});
}

/**
 * The longest entry name written, in UTF-8 bytes and a ` (n)` suffix included:
 * inside the 255-byte name limit of common file systems, and readable in a
 * listing. Bytes, not UTF-16 units: 180 units of CJK are 540 bytes.
 */
const MAX_ENTRY = 180;

const encoder = new TextEncoder();
const byteLength = (text: string) => encoder.encode(text).byteLength;

/** The longest prefix of `text` within `max` UTF-8 bytes, never half a code point. */
function cutToBytes(text: string, max: number): string {
	let kept = '';
	let used = 0;
	for (const character of text) {
		used += byteLength(character);
		if (used > max) break;
		kept += character;
	}
	return kept;
}

function safeBasename(raw: string): string {
	const segment = raw.normalize('NFC').split(/[/\\]/).pop() ?? '';
	const cleaned = segment
		.replace(/[\p{Cc}\p{Cf}]/gu, '')
		.replace(/^[.\s]+/, '')
		.replace(/[.\s]+$/, '');
	if (cleaned.length === 0) return FALLBACK_ENTRY;
	if (byteLength(cleaned) <= MAX_ENTRY) return cleaned;

	// Cut the stem, never the extension: a PDF must still open as one.
	const dot = cleaned.lastIndexOf('.');
	const extension = dot > 0 && byteLength(cleaned.slice(dot)) <= 16 ? cleaned.slice(dot) : '';
	return `${cutToBytes(cleaned, MAX_ENTRY - byteLength(extension)).trimEnd()}${extension}`;
}

/**
 * `{organisation}-documents-{YYYY-MM-DD}.zip`, the organisation reduced to
 * ASCII letters, digits and hyphens so the name survives every file system
 * and the `Content-Disposition` header unescaped. The date is UTC, as the
 * watermark's timestamp is.
 */
export function archiveName(organizationName: string, at: Date): string {
	const slug = organizationName
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');

	return `${slug || 'documents'}-documents-${at.toISOString().slice(0, 10)}.zip`;
}
