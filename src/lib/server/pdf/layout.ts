import { rgb, type PDFDocument, type PDFFont, type PDFPage } from 'pdf-lib';
import { coverageOf, degradeToCoverage } from './text';
import type { Root, RootContent } from 'mdast';
import type { Faces } from './fonts';

const PAGE: [number, number] = [595, 842];
const MARGIN = { top: 64, bottom: 64, side: 56 };
const BODY = { size: 10.5, leading: 14.5 };
const INDENT = 18;
const HEADING_SIZE = [17, 13.5, 11.5] as const;

export interface LayoutOptions {
	/** Drawn once, above the body, as the document's own title. */
	title: string;
	/** A line under the title, before the body. The record's preamble. */
	lead?: string;
	/**
	 * A labelled block after the body — the signature block of a record.
	 *
	 * Label and value rather than more Markdown, because the values are what a
	 * requester typed: run through the parser, a name containing `**` would come
	 * out bold on the one document where it must come out verbatim.
	 */
	closing?: {
		heading: string;
		fields: readonly { label: string; value: string }[];
	};
}

/** One styled fragment of a line. Wrapping happens over these, not over nodes. */
interface Piece {
	text: string;
	font: PDFFont;
}

/**
 * Draws an agreement body onto fresh pages of `pdf`.
 *
 * The engine is a cursor walked over the mdast: it never measures a block
 * ahead of time, it asks before every single line whether that line still fits.
 * That is what carries a nested list across a page boundary — the check lives
 * below the list, at the line, so a list is not a unit that can overflow.
 */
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

	/** A list marker waiting for the line it belongs beside. */
	private marker: { text: string; x: number } | undefined;

	/**
	 * One coverage set per face, built on first use.
	 *
	 * `getCharacterSet()` assembles an array of every mapped code point — 1614
	 * of them for the bundled face — and every word of every line asks about the
	 * face that draws it. Per face rather than per document because the four
	 * files are the operator's and need not agree: a set whose italic covers
	 * less than its regular would otherwise box the emphasised words only.
	 */
	private readonly coverages = new Map<PDFFont, ReadonlySet<number>>();

	constructor(
		private readonly pdf: PDFDocument,
		readonly faces: Faces
	) {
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

	/** Vertical space, collapsed at the top of a page so blocks do not sag. */
	space(amount: number): void {
		if (this.y < PAGE[1] - MARGIN.top) this.y -= amount;
	}

	/** Break first if `height` would not fit. Called before drawing, never after. */
	fit(height: number): void {
		if (this.y - height >= MARGIN.bottom) return;
		this.page = this.pdf.addPage(PAGE);
		this.y = PAGE[1] - MARGIN.top;
	}

	/** Places `text` on the next line drawn, at `x`, rather than on its own. */
	pendMarker(text: string, x: number): void {
		// Degraded like everything else drawn, even though a marker is this
		// engine's own literal rather than anything anybody typed: the face is
		// the operator's, and a bullet it has no glyph for would be one more
		// anonymous box. The claim this file makes is that no character reaches
		// the page unrepresented, not that most of them do not.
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

		// Wrapping splits a line into one piece per word; drawing it that way
		// would emit a text operator per word and leave the words unjoinable to
		// anything reading the page back. Adjacent pieces in one face are one run.
		for (const run of merge(pieces)) {
			this.page.drawText(run.text, { x, y: this.y - size, size, font: run.font });
			x += run.font.widthOfTextAtSize(run.text, size);
		}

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

/** Flattens inline nodes to styled pieces; `\n` marks a hard break. */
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

/**
 * Wraps styled pieces onto lines, carrying `x` across a run boundary so a bold
 * word mid-sentence does not restart the line.
 *
 * Also the one place every string this engine draws is degraded to the coverage
 * of the face drawing it — `Cursor.line` is called from nowhere else, so the
 * title, the lead, the body and the signature block are all covered by it and
 * no future caller can route around it (spec §6.4).
 */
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
			// A space that would start a line is the wrap point itself, not text.
			if (blank && line.length === 0) continue;

			// Degraded word by word, after the split and before the measurement.
			//
			// After, because U+000A is *not* in the bundled face's coverage: a
			// whole line put through the degrader would draw `[U+000A]` wherever
			// an agreement body has a soft wrap in it. A whitespace token is a
			// space on the page whatever it was in the source, so it is exempt.
			//
			// Before, because degrading lengthens by about seven characters per
			// character, and a width measured on the original would build lines
			// that no longer fit the column.
			//
			// Word by word is also what makes an escape unbreakable at no cost:
			// the interior spaces of `[U+7530 U+4E2D]` were never wrap points,
			// because the escape did not exist when the split ran. What it costs
			// is that undrawable characters either side of a space are named as
			// two escapes rather than one.
			const degraded = blank ? ' ' : degradeToCoverage(token, coverage);

			for (const text of atMostOneColumn(degraded, piece.font, size, available)) {
				const advance = piece.font.widthOfTextAtSize(text, size);
				if (!blank && width + advance > available && line.length > 0) flush();

				line.push({ text, font: piece.font });
				width += advance;
			}
		}
	}

	flush();
}

/**
 * `token`, split only if no line could ever hold it whole.
 *
 * One piece normally: a word wraps whole, and an over-long word without an
 * interior space still overflows exactly as it did before — this is not the
 * place to hyphenate. The case that matters is a degraded escape, the only
 * token this engine produces with a space inside it. A full one measures 231pt
 * at body size, which the 483pt column holds twice over but a list nested
 * twenty deep does not. Broken at its code-point boundaries it loses the
 * bracket pair and keeps every code point — the same trade the watermark's
 * `fitSize` makes, because a degradation inside the page beats one off the edge
 * of it.
 *
 * The lookbehind keeps the separating space on the preceding part, so parts
 * that do land on one line read as the escape they came from.
 */
function atMostOneColumn(token: string, font: PDFFont, size: number, available: number): string[] {
	if (font.widthOfTextAtSize(token, size) <= available) return [token];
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

		// The marker is pended rather than drawn: the item's first line has not
		// been laid out yet, and it may land on the next page.
		cursor.pendMarker(node.ordered ? `${start + index}.` : '–', indent);
		blocks(item.children, cursor, indent + INDENT);
	});
}

/**
 * A heading takes two body lines with it or moves overleaf: one alone at the
 * foot of a page changes what the clause overleaf appears to govern.
 */
function heading(source: Piece[], cursor: Cursor, size: number, indent: number): void {
	cursor.space(size * 0.9);
	cursor.fit(size * 1.5 + BODY.leading * 2);
	wrap(source, cursor, size, size * 1.5, indent);
}
