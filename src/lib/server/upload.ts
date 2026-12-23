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

export type UploadReason = 'no-file' | 'too-large' | 'type' | 'pages' | 'unreadable';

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

export function baseName(name: string): string {
	return name.split(/[\\/]/).pop() || 'file';
}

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

/** Pages, not bytes, are what stamping costs. An unreadable file could not be watermarked. */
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

/** pdfjs decodes more streams than pdf-lib, so it needs the stricter check. */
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
