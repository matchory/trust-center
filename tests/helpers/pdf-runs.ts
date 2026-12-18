import {
	decodePDFRawStream,
	PDFArray,
	PDFDict,
	PDFDocument,
	PDFHexString,
	PDFName,
	PDFRawStream,
	PDFString,
	type PDFObject,
	type PDFPageLeaf
} from 'pdf-lib';

/**
 * Two readings of a PDF that `drawnText` (pdf.ts) does not give: the size each
 * run of text is drawn at, and every string the file carries anywhere. Both
 * read pdf-lib's own output only — Identity-H fonts with a `bfchar` ToUnicode
 * map, as `drawnText` explains.
 */

export interface SizedRun {
	text: string;
	/** The `Tf` size in effect, in points (the text matrix is identity or a rotation here). */
	size: number;
}

/** Every text run drawn on one page, with the font size it was drawn at. */
export function sizedRuns(pdf: PDFDocument, pageIndex = 0): SizedRun[] {
	const node = pdf.getPage(pageIndex).node;
	const fonts = fontMaps(node);

	const runs: SizedRun[] = [];
	let cmap: Map<number, string> | undefined;
	let size = 0;
	const operators = /\/([^\s/[\]<>]+)\s+([\d.]+)\s+Tf|<([0-9A-Fa-f]*)>\s*Tj/g;
	for (const match of contentOf(node).matchAll(operators)) {
		if (match[1] !== undefined) {
			cmap = fonts.get(`/${match[1]}`);
			size = Number(match[2]);
		} else {
			runs.push({ text: decodeRun(match[3] ?? '', cmap), size });
		}
	}
	return runs;
}

/**
 * Every text the file holds, wherever it sits: the drawn page text, string
 * values in any dictionary (the Info dictionary included), and the decoded
 * bytes of every stream (XMP metadata, content, anything else).
 */
export function everyText(pdf: PDFDocument): string {
	const out: string[] = [];

	for (let index = 0; index < pdf.getPageCount(); index++) {
		out.push(...sizedRuns(pdf, index).map((run) => run.text));
	}

	const visit = (object: PDFObject | undefined) => {
		if (object instanceof PDFString || object instanceof PDFHexString)
			out.push(object.decodeText());
		else if (object instanceof PDFArray) object.asArray().forEach(visit);
		else if (object instanceof PDFDict) for (const [, value] of object.entries()) visit(value);
		if (object instanceof PDFRawStream) {
			try {
				const bytes = Buffer.from(decodePDFRawStream(object).decode());
				out.push(bytes.toString('latin1'), bytes.toString('utf8'));
			} catch {
				out.push(Buffer.from(object.contents).toString('latin1'));
			}
		}
	};
	for (const [, object] of pdf.context.enumerateIndirectObjects()) visit(object);
	visit(pdf.context.trailerInfo.Info as PDFObject | undefined);

	return out.join('\n');
}

function fontMaps(node: PDFPageLeaf): Map<string, Map<number, string> | undefined> {
	const fonts = new Map<string, Map<number, string> | undefined>();
	const resources = node.Resources()?.lookupMaybe(PDFName.of('Font'), PDFDict);
	for (const [name, value] of resources?.entries() ?? []) {
		const font = node.context.lookup(value, PDFDict);
		fonts.set(name.asString(), font ? toUnicode(font) : undefined);
	}
	return fonts;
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

function toUnicode(font: PDFDict): Map<number, string> | undefined {
	const stream = font.lookup(PDFName.of('ToUnicode'));
	if (!(stream instanceof PDFRawStream)) return undefined;
	const cmap = new Map<number, string>();
	const source = Buffer.from(decodePDFRawStream(stream).decode()).toString('latin1');
	for (const [, code, target] of source.matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
		cmap.set(parseInt(code!, 16), Buffer.from(target!, 'hex').swap16().toString('utf16le'));
	}
	return cmap;
}

function decodeRun(hex: string, cmap: Map<number, string> | undefined): string {
	const bytes = Buffer.from(hex, 'hex');
	if (!cmap) return bytes.toString('latin1');
	let text = '';
	for (let index = 0; index + 1 < bytes.length; index += 2) {
		text += cmap.get(bytes.readUInt16BE(index)) ?? '';
	}
	return text;
}

/** The first entry of the trailer's `/ID`, in hex: the file identifier a re-save keeps. */
export function trailerId(pdf: PDFDocument): string | undefined {
	const id = pdf.context.trailerInfo.ID;
	const first = id instanceof PDFArray ? id.get(0) : undefined;
	return first instanceof PDFHexString ? first.asString().toLowerCase() : undefined;
}
