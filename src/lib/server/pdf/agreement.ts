import { PDFDocument } from 'pdf-lib';
import { parseAgreementBody } from '../../markdown/subset.ts';
import { embedFaces } from './fonts.ts';
import { layoutAgreement, type LayoutOptions } from './layout.ts';

export interface AgreementDrawing {
	fontDir: string;
	documentTitle: string;
	bodyMd: string;
	layout: LayoutOptions;
}

export async function drawAgreement(
	input: AgreementDrawing
): Promise<{ bytes: Uint8Array; pages: number }> {
	const pdf = await PDFDocument.create();
	layoutAgreement(
		pdf,
		parseAgreementBody(input.bodyMd),
		await embedFaces(pdf, input.fontDir),
		input.layout
	);
	pdf.setTitle(input.documentTitle);
	return { bytes: await pdf.save(), pages: pdf.getPageCount() };
}
