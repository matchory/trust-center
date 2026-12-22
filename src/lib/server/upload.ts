import {
	assertPdfInflationWithinBounds,
	loadPdfWithinBounds,
	PdfInflationRefused
} from './pdf/inflation';

export interface UploadedFile {
	filename: string;
	contentType: string;
	bytes: Uint8Array;
}

/** Why a file was refused, as a code a page words itself. */
export type UploadReason = 'no-file' | 'too-large' | 'type' | 'pages' | 'unreadable';

/** The message is what an agent's call answers; a console page words `reason`. */
export class UploadRejected extends Error {
	readonly reason: UploadReason;

	constructor(message: string, reason: UploadReason = 'unreadable') {
		super(message);
		this.reason = reason;
	}
}

export interface UploadLimits {
	maxBytes: number;
	allowedTypes: readonly string[];
}

/**
 * Validates one multipart field into bytes. The platform has already buffered
 * the file by the time a form is parsed, so reading it adds no exposure; type
 * and size are checked by `checkUploadBytes`, and the filename is reduced to
 * its basename — it is display metadata and a Content-Disposition value, never
 * a path.
 */
export async function readUpload(
	form: FormData,
	field: string,
	limits: UploadLimits
): Promise<UploadedFile> {
	const value = form.get(field);

	if (!(value instanceof File)) throw new UploadRejected('No file was uploaded.', 'no-file');

	const file = {
		filename: baseName(value.name),
		contentType: value.type,
		bytes: new Uint8Array(await value.arrayBuffer())
	};
	checkUploadBytes(file, limits);
	return file;
}

/** A client-supplied filename reduced to its last path segment. */
export function baseName(name: string): string {
	return name.split(/[\\/]/).pop() || 'file';
}

/**
 * The size and type rules of an upload, on bytes already in hand. The console
 * reads a multipart file and an agent decodes base64; both are judged by this
 * one function, so the wording an operator sees is the wording an agent gets.
 */
export function checkUploadBytes(file: UploadedFile, limits: UploadLimits): void {
	if (file.bytes.length === 0) {
		throw new UploadRejected('No file was uploaded.', 'no-file');
	}

	if (file.bytes.length > limits.maxBytes) {
		throw new UploadRejected(
			`File is too large: ${file.bytes.length} bytes, limit ${limits.maxBytes} bytes.`,
			'too-large'
		);
	}

	if (!limits.allowedTypes.includes(file.contentType)) {
		throw new UploadRejected(
			`Unsupported file type "${file.contentType}". Allowed: ${limits.allowedTypes.join(', ')}.`,
			'type'
		);
	}
}

/**
 * Reads a PDF's page count, refusing one with more pages than the deployment
 * will watermark.
 *
 * `MAX_UPLOAD_MB` bounds bytes, which is not the dimension the cost tracks.
 * Measured at that ceiling: 25 MB across 16,200 pages takes 9.1s and 1.4 GB of
 * resident memory to stamp once, while the same 25 MB across 100 pages takes
 * 0.4s and 77 MB — gated delivery buffers the whole document because pdf-lib
 * does (see `stampPdf`), so a page count is the only bound that limits what one
 * download can cost. Two concurrent downloads of the first file would exhaust a
 * 2 GB container.
 *
 * Bytes that will not parse are refused here too: a document we cannot open is
 * one we cannot prove we stamped, and an unstamped gated download is worse than
 * a refused upload.
 *
 * pdf-lib inflates every object stream on load, so the load is bounded by `maxInflatedBytes`.
 */
export async function readPdfPageCount(
	bytes: Uint8Array,
	maxPages: number,
	maxInflatedBytes: number
): Promise<number> {
	let pages: number;
	try {
		pages = (await loadPdfWithinBounds(bytes, maxInflatedBytes)).getPageCount();
	} catch (cause) {
		if (cause instanceof PdfInflationRefused) {
			throw new UploadRejected(`This PDF cannot be accepted: ${cause.message}.`);
		}
		throw new UploadRejected('This file could not be read as a PDF.');
	}

	if (pages > maxPages) {
		throw new UploadRejected(`PDF has too many pages: ${pages}, limit ${maxPages}.`, 'pages');
	}

	return pages;
}

/**
 * The bound pdfjs needs beyond pdf-lib's load: it finds objects by offset and decodes more
 * streams, so it gets the conservative check, which refuses encodings it cannot count.
 */
export async function assertPdfjsWithinBounds(
	bytes: Uint8Array,
	maxInflatedBytes: number
): Promise<void> {
	try {
		await assertPdfInflationWithinBounds(bytes, maxInflatedBytes);
	} catch (cause) {
		if (cause instanceof PdfInflationRefused) {
			throw new UploadRejected(`This PDF cannot be accepted: ${cause.message}.`);
		}
		throw cause;
	}
}
