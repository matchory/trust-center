import { zipSync, type Zippable } from 'fflate';
import { getBranding } from '../content/branding';
import { deliverGatedFile, recordDownload, type DeliveredFile } from './serve';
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
 * "Download all" (spec §6.9): every ready document in one archive, each
 * delivered exactly as a single download is — the same checks, the same
 * watermark — and each recorded with the same `document.downloaded` event.
 *
 * All or nothing. Every file is delivered before any event is written; if one
 * cannot be (access lapsed, the file was unpublished, its object is gone, the
 * ceiling is passed), the answer is `null` and nothing is recorded, so the log
 * never shows a download nobody received and nobody receives part of a bundle.
 *
 * The events are written after the archive is built and before it is returned.
 * If writing one throws, the error propagates and the response fails, and the
 * events already written stay: the log is append-only. That is the deliberate,
 * conservative order — an event without a delivery is preferable to a delivery
 * without an event.
 *
 * `at` is stamped on every page and is the archive's modification time, so the
 * same input at the same `at` produces the same bytes.
 */
export async function bundleReadyDocuments(
	db: Db,
	input: {
		requester: NonNullable<App.Locals['requester']>;
		locale: string;
		fileIds: string[];
		tiers: readonly DocumentTier[];
		ip: string | null;
		ua: string | null;
		at?: Date;
	}
): Promise<{ filename: string; bytes: Uint8Array } | null> {
	const at = input.at ?? new Date();
	const delivered: DeliveredFile[] = [];
	let total = 0;

	// One at a time, so a bundle that passes the ceiling stops holding files as
	// soon as it does rather than after all of them are in memory.
	for (const fileId of input.fileIds) {
		const file = await deliverGatedFile(db, {
			fileId,
			requester: input.requester,
			locale: input.locale,
			tiers: input.tiers,
			at
		});
		if (!file) return null;

		total += file.bytes.byteLength;
		if (total > BUNDLE_MAX_BYTES) return null;

		delivered.push(file);
	}

	const names = entryNames(delivered.map((file) => file.filename));
	const entries: Zippable = {};
	delivered.forEach((file, index) => {
		// Stored, not deflated: a PDF's streams are already compressed, and a
		// second pass costs CPU for a few bytes.
		entries[names[index]!] = [file.bytes, { level: 0, mtime: at }];
	});

	const bytes = zipSync(entries);
	const filename = archiveName((await getBranding(db)).organizationName, at);

	for (const file of delivered) {
		await recordDownload(db, file, {
			requesterId: input.requester.id,
			ip: input.ip,
			ua: input.ua
		});
	}

	return { filename, bytes };
}

const FALLBACK_ENTRY = 'document.pdf';

/**
 * One safe, distinct entry name per file. A stored filename is whatever an
 * operator uploaded, and an archive entry is a path an unzip tool will write:
 * so only the last path segment survives, control characters and leading dots
 * go (no hidden files, no `..`), and a name left empty becomes `document.pdf`.
 * Names are compared without case, because the archive is unpacked on file
 * systems that do, and a later duplicate gets ` (2)`, ` (3)` before its
 * extension.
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
			name = `${stem} (${count})${extension}`;
		}

		taken.add(name.toLowerCase());
		return name;
	});
}

function safeBasename(raw: string): string {
	const segment = raw.split(/[/\\]/).pop() ?? '';
	const cleaned = segment
		.replace(/[\u0000-\u001f\u007f]/g, '')
		.replace(/^[.\s]+/, '')
		.trim();
	return cleaned.length > 0 ? cleaned : FALLBACK_ENTRY;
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
		.replace(/[̀-ͯ]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');

	return `${slug || 'documents'}-documents-${at.toISOString().slice(0, 10)}.zip`;
}
