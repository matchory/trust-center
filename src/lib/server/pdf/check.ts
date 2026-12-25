import {
	assertPdfInflationWithinBounds,
	loadPdfWithinBounds,
	PdfInflationRefused
} from './inflation.ts';

export interface PdfCheckInput {
	source: Uint8Array;
	maxInflatedBytes: number;
	/** What pdfjs will do with the file. It decodes more streams than pdf-lib, so it has a check of its own. */
	pdfjs: 'parses' | 'draws';
}

/** A refusal is an answer, not an error: an error means that the check itself failed. */
export type PdfCheck =
	| { readable: true; pages: number; pdfjsRefusal: string | null }
	| { readable: false; refusal: string | null };

export async function checkPdf(input: PdfCheckInput): Promise<PdfCheck> {
	const { source, maxInflatedBytes, pdfjs } = input;
	let pages: number;
	try {
		pages = (await loadPdfWithinBounds(source, maxInflatedBytes)).getPageCount();
	} catch (cause) {
		return { readable: false, refusal: refusalIn(cause) };
	}
	try {
		await assertPdfInflationWithinBounds(source, maxInflatedBytes, pdfjs);
	} catch (cause) {
		const pdfjsRefusal = refusalIn(cause);
		if (pdfjsRefusal === null) throw cause;
		return { readable: true, pages, pdfjsRefusal };
	}
	return { readable: true, pages, pdfjsRefusal: null };
}

const refusalIn = (cause: unknown) => (cause instanceof PdfInflationRefused ? cause.message : null);
