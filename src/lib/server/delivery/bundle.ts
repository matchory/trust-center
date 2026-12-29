import { getBranding } from '../content/branding';
import {
	checkPublicFile,
	deliverGatedFile,
	recordDownload,
	type ArchivedFile,
	type DeliveredFile
} from './serve';
import { slotPool, timedBody } from './slots';
import { openSpool } from './spool';
import { storedZip } from './zip';
import type { PublicDocumentCategory, PublicDocumentFile } from '../content/documents';
import type { DocumentTier } from '../../content-types';
import type { Db } from '../db';

export const BUNDLE_MAX_BYTES = 200 * 1024 * 1024;

/** Per process, because memory is. Held until an archive is on disk, or read if it is in memory. */
export const BUNDLE_CONCURRENCY = 2;

export const claimBundleSlot = slotPool(BUNDLE_CONCURRENCY);

const claimPerson = slotPool(Number.POSITIVE_INFINITY);

/** Whether an archive of theirs is being built or sent. */
export const bundleRunning = claimPerson.holds;

interface Archive {
	filename: string;
	size: number;
	body: ReadableStream<Uint8Array>;
}

interface DownloadOrigin {
	fileIds: readonly string[];
	ip: string | null;
	ua: string | null;
	at?: Date;
	maxBytes?: number;
}

/** `running`: this person has an archive under way. `busy`: no slot or no room on disk is free. */
export async function bundleReadyDocuments(
	db: Db,
	input: DownloadOrigin & {
		requester: NonNullable<App.Locals['requester']>;
		locale: string;
		tiers: readonly DocumentTier[];
	}
): Promise<Archive | 'running' | 'busy' | null> {
	const releasePerson = claimPerson(input.requester.id);
	if (!releasePerson) return 'running';
	const releaseSlot = claimBundleSlot();
	const spool = releaseSlot && (await openSpool(input.maxBytes ?? BUNDLE_MAX_BYTES));
	if (!spool) {
		releaseSlot?.();
		releasePerson();
		return 'busy';
	}

	const release = () => {
		releaseSlot();
		releasePerson();
		void spool.close();
	};

	let archive: Archive | null = null;
	try {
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
			(file) => file.bytes.byteLength,
			async ({ bytes, ...file }) => ({ ...file, ...(await spool.add(bytes)) })
		);
		spool.seal();
		if (!spool.inMemory) releaseSlot();

		archive =
			files &&
			(await recordedArchive(db, files, at, release, {
				requesterId: input.requester.id,
				ip: input.ip,
				ua: input.ua,
				watermarked: true
			}));
		return archive;
	} finally {
		if (!archive) release();
	}
}

/** Sent from storage as it is read, so a slow reader holds no copy of the archive. */
export async function packPublicDocuments(db: Db, input: DownloadOrigin): Promise<Archive | null> {
	const files = await everyFile(
		input,
		(fileId) => checkPublicFile(db, fileId),
		(file) => file.size,
		async (file) => file
	);
	return (
		files &&
		recordedArchive(db, files, input.at ?? new Date(), () => {}, {
			requesterId: null,
			ip: input.ip,
			ua: input.ua,
			watermarked: false
		})
	);
}

/** Null when a download could not be recorded; `release` is then the caller's to call. */
async function recordedArchive(
	db: Db,
	files: readonly ArchivedFile[],
	at: Date,
	release: () => void,
	context: Parameters<typeof recordDownload>[2]
): Promise<Archive | null> {
	const names = entryNames(files.map((file) => file.filename));
	const zip = storedZip(
		files.map(({ size, crc32, open }, index) => ({ name: names[index]!, size, crc32, open })),
		at
	);
	const filename = archiveName((await getBranding(db)).organizationName, at);

	if (!(await recordAll(db, files, context))) return null;
	return { filename, size: zip.size, body: timedBody(zip.chunks(), zip.size, release) };
}

/** All of them within the ceiling, or null. */
async function everyFile<File, Kept>(
	input: DownloadOrigin,
	deliver: (fileId: string) => Promise<File | null>,
	sizeOf: (file: File) => number,
	keep: (file: File) => Promise<Kept>
): Promise<Kept[] | null> {
	const maxBytes = input.maxBytes ?? BUNDLE_MAX_BYTES;
	const files: Kept[] = [];
	let total = 0;

	for (const fileId of input.fileIds) {
		const file = await deliver(fileId);
		if (!file) return null;

		total += sizeOf(file);
		if (total > maxBytes) return null;

		files.push(await keep(file));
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
