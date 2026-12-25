import { rgb, type PDFDocument, type PDFFont, type PDFPage } from 'pdf-lib';
import { coverageOf, degradeToCoverage } from './text.ts';
import type { Root, RootContent } from 'mdast';
import type { Faces } from './fonts.ts';

const PAGE: [number, number] = [595, 842];
const MARGIN = { top: 64, bottom: 64, side: 56 };
const BODY = { size: 10.5, leading: 14.5 };
const INDENT = 18;
const HEADING_SIZE = [17, 13.5, 11.5] as const;

export interface LayoutOptions {
	title: string;
	lead?: string;
	/** Not Markdown: a typed name holding `**` must come out verbatim. */
	closing?: {
		heading: string;
		fields: readonly { label: string; value: string }[];
	};
}

interface Piece {
	text: string;
	font: PDFFont;
}

export function layoutAgreement(
	pdf: PDFDocument,
	root: Root,
	faces: Faces,
	options: LayoutOptions
): void {
	const cursor = new Cursor(pdf, faces);

	heading([{ text: options.title, font: faces.bold }], cursor, HEADING_SIZE[0], 0);

	if (options.lead !== undefined) {
		cursor.space(BODY.leading * 0.5);
		wrap([{ text: options.lead, font: faces.italic }], cursor, BODY.size, BODY.leading, 0);
		cursor.rule();
	}

	blocks(root.children, cursor, 0);

	if (options.closing) {
		cursor.rule();
		heading([{ text: options.closing.heading, font: faces.bold }], cursor, HEADING_SIZE[1], 0);

		for (const field of options.closing.fields) {
			cursor.space(BODY.leading * 0.35);
			wrap(
				[
					{ text: `${field.label}: `, font: faces.bold },
					{ text: field.value, font: faces.regular }
				],
				cursor,
				BODY.size,
				BODY.leading,
				0
			);
		}
	}
}

class Cursor {
	private page: PDFPage;
	private y: number;

	private marker: { text: string; x: number } | undefined;

	/** Per face: an operator's four files need not cover the same characters. */
	private readonly coverages = new Map<PDFFont, ReadonlySet<number>>();

	private readonly pdf: PDFDocument;
	readonly faces: Faces;

	/** Shaping a word is nearly all of the work, and a contract repeats its words. */
	private readonly widths = new Map<PDFFont, Map<string, number>>();

	constructor(pdf: PDFDocument, faces: Faces) {
		this.pdf = pdf;
		this.faces = faces;
		this.page = pdf.addPage(PAGE);
		this.y = PAGE[1] - MARGIN.top;
	}

	get width(): number {
		return PAGE[0] - MARGIN.side * 2;
	}

	coverage(font: PDFFont): ReadonlySet<number> {
		let set = this.coverages.get(font);
		if (!set) this.coverages.set(font, (set = coverageOf(font)));
		return set;
	}

	measure(text: string, font: PDFFont, size: number): number {
		let widths = this.widths.get(font);
		if (!widths) this.widths.set(font, (widths = new Map()));
		const key = `${size} ${text}`;
		let width = widths.get(key);
		if (width === undefined) widths.set(key, (width = font.widthOfTextAtSize(text, size)));
		return width;
	}

	space(amount: number): void {
		if (this.y < PAGE[1] - MARGIN.top) this.y -= amount;
	}

	fit(height: number): void {
		if (this.y - height >= MARGIN.bottom) return;
		this.page = this.pdf.addPage(PAGE);
		this.y = PAGE[1] - MARGIN.top;
	}

	pendMarker(text: string, x: number): void {
		this.marker = { text: degradeToCoverage(text, this.coverage(this.faces.regular)), x };
	}

	line(pieces: Piece[], size: number, leading: number, indent: number): void {
		this.fit(leading);

		let x = MARGIN.side + indent;
		if (this.marker) {
			this.page.drawText(this.marker.text, {
				x: MARGIN.side + this.marker.x,
				y: this.y - size,
				size,
				font: this.faces.regular
			});
			this.marker = undefined;
		}

		// One text operator per run, so a reader of the PDF can join the words.
		const runs = merge(pieces);
		runs.forEach((run, index) => {
			this.page.drawText(run.text, { x, y: this.y - size, size, font: run.font });
			if (index < runs.length - 1) x += run.font.widthOfTextAtSize(run.text, size);
		});

		this.y -= leading;
	}

	rule(): void {
		this.space(BODY.leading);
		this.fit(BODY.leading);
		this.page.drawLine({
			start: { x: MARGIN.side, y: this.y },
			end: { x: PAGE[0] - MARGIN.side, y: this.y },
			thickness: 0.5,
			color: rgb(0.75, 0.75, 0.75)
		});
		this.y -= BODY.leading;
	}
}

function merge(pieces: Piece[]): Piece[] {
	const runs: Piece[] = [];
	for (const piece of pieces) {
		const last = runs.at(-1);
		if (last?.font === piece.font) last.text += piece.text;
		else runs.push({ ...piece });
	}
	return runs;
}

function face(faces: Faces, bold: boolean, italic: boolean): PDFFont {
	if (bold && italic) return faces.boldItalic;
	if (bold) return faces.bold;
	if (italic) return faces.italic;
	return faces.regular;
}

function pieces(nodes: RootContent[], faces: Faces, bold = false, italic = false): Piece[] {
	const out: Piece[] = [];
	for (const node of nodes) {
		if (node.type === 'text') out.push({ text: node.value, font: face(faces, bold, italic) });
		else if (node.type === 'strong') out.push(...pieces(node.children, faces, true, italic));
		else if (node.type === 'emphasis') out.push(...pieces(node.children, faces, bold, true));
		else if (node.type === 'break') out.push({ text: '\n', font: face(faces, bold, italic) });
	}
	return out;
}

function wrap(
	source: Piece[],
	cursor: Cursor,
	size: number,
	leading: number,
	indent: number
): void {
	const available = cursor.width - indent;
	let line: Piece[] = [];
	let width = 0;

	const flush = (): void => {
		if (line.length > 0) cursor.line(line, size, leading, indent);
		line = [];
		width = 0;
	};

	for (const piece of source) {
		const coverage = cursor.coverage(piece.font);

		for (const token of piece.text.split(/(\s+)/)) {
			if (token.length === 0) continue;
			if (token === '\n') {
				flush();
				continue;
			}

			const blank = /^\s+$/.test(token);
			if (blank && line.length === 0) continue;

			// After the split, or a soft wrap would be drawn as `[U+000A]`, which the face has no glyph for.
			// Before the measurement, because degrading makes the text longer.
			const degraded = blank ? ' ' : degradeToCoverage(token, coverage);

			for (const text of atMostOneColumn(degraded, piece.font, size, available, cursor)) {
				const advance = cursor.measure(text, piece.font, size);
				if (!blank && width + advance > available && line.length > 0) flush();

				line.push({ text, font: piece.font });
				width += advance;
			}
		}
	}

	flush();
}

/** Only a degraded escape holds a space; it is split when no line could hold it whole. */
function atMostOneColumn(
	token: string,
	font: PDFFont,
	size: number,
	available: number,
	cursor: Cursor
): string[] {
	if (cursor.measure(token, font, size) <= available) return [token];
	return token.split(/(?<= )/);
}

function blocks(nodes: RootContent[], cursor: Cursor, indent: number): void {
	for (const node of nodes) {
		if (node.type === 'heading') {
			const size = HEADING_SIZE[Math.min(node.depth, HEADING_SIZE.length) - 1]!;
			heading(pieces(node.children, cursor.faces, true), cursor, size, indent);
		} else if (node.type === 'paragraph') {
			cursor.space(BODY.leading * 0.5);
			wrap(pieces(node.children, cursor.faces), cursor, BODY.size, BODY.leading, indent);
		} else if (node.type === 'list') {
			cursor.space(BODY.leading * 0.4);
			listItems(node, cursor, indent);
		} else if (node.type === 'thematicBreak') {
			cursor.rule();
		}
	}
}

function listItems(
	node: Extract<RootContent, { type: 'list' }>,
	cursor: Cursor,
	indent: number
): void {
	const start = node.start ?? 1;

	node.children.forEach((item, index) => {
		if (item.type !== 'listItem') return;

		cursor.pendMarker(node.ordered ? `${start + index}.` : '–', indent);
		blocks(item.children, cursor, indent + INDENT);
	});
}

/** Alone at the foot of a page, a heading changes what the clause overleaf appears to govern. */
function heading(source: Piece[], cursor: Cursor, size: number, indent: number): void {
	cursor.space(size * 0.9);
	cursor.fit(size * 1.5 + BODY.leading * 2);
	wrap(source, cursor, size, size * 1.5, indent);
}
