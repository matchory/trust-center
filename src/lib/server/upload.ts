import { runPdfJob } from './pdf/pool';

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

const unacceptable = (refusal: string) =>
	new UploadRejected(`This PDF cannot be accepted: ${refusal}.`);

/**
 * Pages, not bytes, are what stamping costs. An unreadable file could not be watermarked. One that
 * pdfjs may not draw is accepted, without a thumbnail; one that it is to parse is refused.
 */
export async function checkPdfUpload(
	bytes: Uint8Array,
	limits: { maxPages: number; maxInflatedBytes: number; pdfjs: 'parses' | 'draws' }
): Promise<{ pages: number; drawable: boolean }> {
	const { maxPages, maxInflatedBytes, pdfjs } = limits;
	// A copy, as the caller goes on with its bytes. Cloning a view would copy all of its buffer.
	const source = new Uint8Array(bytes);
	const check = await runPdfJob(
		{ kind: 'check', source, maxInflatedBytes, pdfjs },
		// Callers may wait inside a transaction.
		{ transfer: [source.buffer], urgent: true }
	);

	if (!check.readable) {
		if (check.refusal !== null) throw unacceptable(check.refusal);
		throw new UploadRejected('This file could not be read as a PDF.');
	}
	const { pages, pdfjsRefusal } = check;
	if (pages > maxPages) {
		throw new UploadRejected(`PDF has too many pages: ${pages}, limit ${maxPages}.`, 'pages');
	}
	if (pdfjs === 'parses' && pdfjsRefusal !== null) throw unacceptable(pdfjsRefusal);
	return { pages, drawable: pdfjsRefusal === null };
}
