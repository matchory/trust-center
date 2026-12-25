import { deflateSync } from 'node:zlib';
import {
	decodePDFRawStream,
	PDFArray,
	PDFDict,
	PDFDocument,
	PDFName,
	PDFRawStream,
	StandardFonts,
	type PDFPageLeaf
} from 'pdf-lib';

export async function blankPdf(pages = 1): Promise<Uint8Array> {
	const pdf = await PDFDocument.create();
	for (let index = 0; index < pages; index++) pdf.addPage([595, 842]);
	pdf.setTitle('fixture');
	return pdf.save();
}

/** The import tells headings from body by relative `size`, so a fixture has to vary it. */
export async function textPdf(
	lines: readonly { text: string; size: number }[]
): Promise<Uint8Array> {
	const pdf = await PDFDocument.create();
	const font = await pdf.embedFont(StandardFonts.Helvetica);
	const page = pdf.addPage([595, 842]);

	let y = 800;
	for (const line of lines) {
		page.drawText(line.text, { x: 50, y, size: line.size, font });
		y -= line.size * 1.6;
	}

	return pdf.save();
}

export const stream = (dict: string, data: Buffer): (string | Buffer)[] => [
	`<< ${dict} /Length ${data.length} >>\nstream\n`,
	data,
	'\nendstream'
];

/** One A4 page whose objects 4 and up are the caller's. pdfjs rebuilds the missing xref table. */
export function onePage(resources: string, ...objects: (string | Buffer)[][]): Uint8Array {
	const page = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << ${resources} >> >>`;
	const all = [
		['<< /Type /Catalog /Pages 2 0 R >>'],
		['<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
		[page],
		...objects
	];
	return new Uint8Array(
		Buffer.concat([
			Buffer.from('%PDF-1.4\n'),
			...all.flatMap((parts, index) => [
				Buffer.from(`${index + 1} 0 obj\n`),
				...parts.map((part) => (typeof part === 'string' ? Buffer.from(part, 'latin1') : part)),
				Buffer.from('\nendobj\n')
			]),
			Buffer.from('trailer\n<< /Root 1 0 R >>\n%%EOF\n')
		])
	);
}

export const pdfUnpackingTo = (bytes: number) =>
	onePage('', stream('/Filter /FlateDecode', deflateSync(Buffer.alloc(bytes, ' '))));

/**
 * pdf-lib compresses content streams and writes glyph indices, not characters, so text is only
 * readable through each font's own `ToUnicode` map.
 */
export async function drawnText(bytes: Uint8Array): Promise<string> {
	const pdf = await PDFDocument.load(bytes);
	return pdf
		.getPages()
		.map((page) => decodePage(page.node))
		.filter((text) => text.length > 0)
		.join('\n');
}

type CMap = Map<number, string> | undefined;

function decodePage(node: PDFPageLeaf): string {
	const fonts = new Map<string, CMap>();
	const resources = node.Resources()?.lookupMaybe(PDFName.of('Font'), PDFDict);
	for (const [name, value] of resources?.entries() ?? []) {
		const font = node.context.lookup(value, PDFDict);
		fonts.set(name.asString(), font ? toUnicodeCMap(font) : undefined);
	}

	const runs: string[] = [];
	let current: CMap;

	const operators = /\/([^\s/[\]<>]+)\s+[\d.]+\s+Tf|<([0-9A-Fa-f]*)>\s*Tj/g;
	for (const match of contentOf(node).matchAll(operators)) {
		if (match[1] !== undefined) current = fonts.get(`/${match[1]}`);
		else runs.push(decodeRun(match[2] ?? '', current));
	}

	return runs.join('\n');
}

function contentOf(node: PDFPageLeaf): string {
	const contents = node.Contents();
	const streams =
		contents instanceof PDFArray
			? contents.asArray().map((ref) => node.context.lookup(ref))
			: [contents];

	return streams
		.filter((stream): stream is PDFRawStream => stream instanceof PDFRawStream)
		.map((stream) => Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1'))
		.join('\n');
}

/** Only `bfchar`: pdf-lib emits no `bfrange`. */
function toUnicodeCMap(font: PDFDict): CMap {
	const stream = font.lookup(PDFName.of('ToUnicode'));
	if (!(stream instanceof PDFRawStream)) return undefined;

	const cmap = new Map<number, string>();
	const source = Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1');
	for (const [, code, target] of source.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
		// CMap targets are UTF-16BE; Node only decodes UTF-16LE.
		cmap.set(parseInt(code!, 16), Buffer.from(target!, 'hex').swap16().toString('utf16le'));
	}
	return cmap;
}

function decodeRun(hex: string, cmap: CMap): string {
	const bytes = Buffer.from(hex, 'hex');

	if (!cmap) return bytes.toString('latin1');

	let text = '';
	for (let index = 0; index + 1 < bytes.length; index += 2) {
		text += cmap.get(bytes.readUInt16BE(index)) ?? '';
	}
	return text;
}
