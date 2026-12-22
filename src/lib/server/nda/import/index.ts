import { UploadRejected, type UploadedFile } from '../../upload';
import { docxToMarkdown } from './docx';
import { pdfToMarkdown } from './pdf';

export const IMPORT_TYPES = [
	'application/pdf',
	'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
] as const;

export interface ImportedBody {
	markdown: string;
	dropped: string[];
}

export async function importAgreementBody(file: UploadedFile): Promise<ImportedBody> {
	if (file.contentType === 'application/pdf') {
		return { markdown: await pdfToMarkdown(file.bytes), dropped: [] };
	}

	if (file.contentType === IMPORT_TYPES[1]) {
		return docxToMarkdown(file.bytes);
	}

	throw new UploadRejected(`Cannot import a file of type "${file.contentType}".`);
}
