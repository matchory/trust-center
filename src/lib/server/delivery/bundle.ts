import JSZip from 'jszip';
import { getBranding } from '../content/branding';
import {
	checkPublicFile,
	deliverGatedFile,
	recordDownload,
	type DeliveredFile,
	type PublicFile
} from './serve';
import { slotPool, timedBody } from './slots';
import { storedZip } from './zip';
import type { PublicDocumentCategory, PublicDocumentFile } from '../content/documents';
import type { DocumentTier } from '../../content-types';
import type { Db } from '../db';

export const BUNDLE_MAX_BYTES = 200 * 1024 * 1024;

/** Per process, because memory is. */
export const BUNDLE_CONCURRENCY = 2;

export const claimBundleSlot = slotPool(BUNDLE_CONCURRENCY);

interface DownloadOrigin {
	fileIds: readonly string[];
	ip: string | null;
	ua: string | null;
	at?: Date;
	maxBytes?: number;
}

export async function bundleReadyDocuments(
	db: Db,
	input: DownloadOrigin & {
		requester: NonNullable<App.Locals['requester']>;
		locale: string;
		tiers: readonly DocumentTier[];
	}
): Promise<{ filename: string; bytes: Uint8Array } | null> {
	const at = input.at ?? new Date();
	const files = await everyFile(
		input,
		(fileId) =>
			deliverGatedFile(db, {
				fileId,
				requester: input.requester,
				locale: input.locale,
				tiers: input.tiers,
				at
			}),
		(file) => file.bytes.byteLength
	);
	if (!files) return null;

	const names = entryNames(files.map((file) => file.filename));
	const zip = new JSZip();
	files.forEach((file, index) => {
		// Stored, not deflated: a PDF's streams are already compressed.
		zip.file(names[index]!, file.bytes, { date: at, compression: 'STORE' });
	});
	const bytes = await zip.generateAsync({ type: 'uint8array' });
	const filename = archiveName((await getBranding(db)).organizationName, at);

	const recorded = await recordAll(db, files, {
		requesterId: input.requester.id,
		ip: input.ip,
		ua: input.ua,
		watermarked: true
	});
	return recorded ? { filename, bytes } : null;
}

/** Sent from storage as it is read, so a slow reader holds no copy of the archive. */
export async function packPublicDocuments(
	db: Db,
	input: DownloadOrigin
): Promise<{ filename: string; size: number; body: ReadableStream<Uint8Array> } | null> {
	const at = input.at ?? new Date();
	const files = await everyFile(
		input,
		(fileId) => checkPublicFile(db, fileId),
		(file: PublicFile) => file.size
	);
	if (!files) return null;

	const names = entryNames(files.map((file) => file.filename));
	const zip = storedZip(
		files.map(({ size, crc32, open }, index) => ({ name: names[index]!, size, crc32, open })),
		at
	);
	const filename = archiveName((await getBranding(db)).organizationName, at);

	const recorded = await recordAll(db, files, {
		requesterId: null,
		ip: input.ip,
		ua: input.ua,
		watermarked: false
	});
	return recorded ? { filename, size: zip.size, body: timedBody(zip.chunks(), zip.size) } : null;
}

/** All of them within the ceiling, or null. */
async function everyFile<File>(
	input: DownloadOrigin,
	deliver: (fileId: string) => Promise<File | null>,
	sizeOf: (file: File) => number
): Promise<File[] | null> {
	const maxBytes = input.maxBytes ?? BUNDLE_MAX_BYTES;
	const files: File[] = [];
	let total = 0;

	for (const fileId of input.fileIds) {
		const file = await deliver(fileId);
		if (!file) return null;

		total += sizeOf(file);
		if (total > maxBytes) return null;

		files.push(file);
	}
	return files;
}

/** One transaction, after every file is known to be deliverable: all of the events, or none. */
async function recordAll(
	db: Db,
	files: readonly Pick<DeliveredFile, 'fileId' | 'documentId' | 'audit'>[],
	context: Parameters<typeof recordDownload>[2]
): Promise<boolean> {
	return db.transaction(async (tx) => {
		for (const file of files) {
			if (!(await recordDownload(tx, file, context))) return false;
		}
		return true;
	});
}

export function publicPackFiles(
	categories: readonly PublicDocumentCategory[]
): PublicDocumentFile[] {
	return categories.flatMap((category) =>
		category.documents.flatMap((item) => (item.tier === 'public' && item.file ? [item.file] : []))
	);
}

const FALLBACK_ENTRY = 'document.pdf';

/** An unzip tool writes these paths: no traversal, hidden files, bidi overrides or case-only duplicates. */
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

/** UTF-8 bytes, ` (n)` suffix included: common file systems limit a name to 255 bytes. */
const MAX_ENTRY = 180;

const encoder = new TextEncoder();
const byteLength = (text: string) => encoder.encode(text).byteLength;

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

	const dot = cleaned.lastIndexOf('.');
	const extension = dot > 0 && byteLength(cleaned.slice(dot)) <= 16 ? cleaned.slice(dot) : '';
	return `${cutToBytes(cleaned, MAX_ENTRY - byteLength(extension)).trimEnd()}${extension}`;
}

export function archiveName(organizationName: string, at: Date): string {
	const slug = organizationName
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');

	return `${slug || 'documents'}-documents-${at.toISOString().slice(0, 10)}.zip`;
}
