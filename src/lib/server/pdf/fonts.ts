import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import fontkit from '@pdf-lib/fontkit';
import type { PDFDocument, PDFFont } from 'pdf-lib';

export interface Faces {
	regular: PDFFont;
	bold: PDFFont;
	italic: PDFFont;
	boldItalic: PDFFont;
}

const FILES = {
	regular: 'regular.ttf',
	bold: 'bold.ttf',
	italic: 'italic.ttf',
	boldItalic: 'bold-italic.ttf'
} as const;

export async function embedFaces(pdf: PDFDocument, dir: string): Promise<Faces> {
	const [regular, bold, italic, boldItalic] = await Promise.all([
		embedFace(pdf, dir, 'regular'),
		embedFace(pdf, dir, 'bold'),
		embedFace(pdf, dir, 'italic'),
		embedFace(pdf, dir, 'boldItalic')
	]);

	return { regular, bold, italic, boldItalic };
}

/** Embedded because a standard PDF font is WinAnsi-only and cannot encode every name. */
export async function embedFace(
	pdf: PDFDocument,
	dir: string,
	face: keyof Faces
): Promise<PDFFont> {
	pdf.registerFontkit(fontkit);

	return pdf.embedFont(await readFile(join(dir, FILES[face])), { subset: true });
}
