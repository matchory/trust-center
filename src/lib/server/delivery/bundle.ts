import { zipSync, type Zippable } from 'fflate';
import { getBranding } from '../content/branding';
import { deliverGatedFile, deliverPublicFile, recordDownload, type DeliveredFile } from './serve';
import type { PublicDocumentCategory, PublicDocumentFile } from '../content/documents';
import type { DocumentTier } from '../../content-types';
import type { Db } from '../db';

export const BUNDLE_MAX_BYTES = 200 * 1024 * 1024;

/** Per process, because memory is. Two pools, so public traffic cannot hold every gated slot. */
export const BUNDLE_CONCURRENCY = 2;
export const PUBLIC_PACK_CONCURRENCY = 1;

const SEND_CHUNK_BYTES = 64 * 1024;

/** What a 1 Mbit/s line needs, plus half a minute. */
export function sendDeadlineMs(byteLength: number): number {
	return 30_000 + (byteLength / 125_000) * 1000;
}

/** Holds the slot until read, cancelled or timed out: a stalled client keeps the bytes in memory. */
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
		// Nothing is queued ahead of the reader, so "closed" means "read".
		{ highWaterMark: 0 }
	);
}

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

export const claimBundleSlot = slotPool(BUNDLE_CONCURRENCY);

export const claimPublicPackSlot = slotPool(PUBLIC_PACK_CONCURRENCY);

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

export function publicPackFiles(
	categories: readonly PublicDocumentCategory[]
): PublicDocumentFile[] {
	return categories.flatMap((category) =>
		category.documents.flatMap((item) => (item.tier === 'public' && item.file ? [item.file] : []))
	);
}

/** Every file is delivered before any event is written, and the events share one transaction. */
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

	for (const fileId of input.fileIds) {
		const file = await input.deliver(fileId);
		if (!file) return null;

		total += file.bytes.byteLength;
		if (total > maxBytes) return null;

		delivered.push(file);
	}

	const names = entryNames(delivered.map((file) => file.filename));
	const entries: Zippable = {};
	delivered.forEach((file, index) => {
		entries[names[index]!] = [file.bytes, { level: 0, mtime: at }];
	});

	const bytes = zipSync(entries);
	const filename = archiveName((await getBranding(db)).organizationName, at);

	await db.transaction(async (tx) => {
		for (const file of delivered) {
			await recordDownload(tx, file, input.record);
		}
	});

	return { filename, bytes };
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
