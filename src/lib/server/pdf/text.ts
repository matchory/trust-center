import type { PDFFont } from 'pdf-lib';

/**
 * How many code points one unrepresentable run names before it summarises the
 * remainder as a count.
 *
 * Uncapped, text written entirely outside the face's coverage expands by about
 * seven characters per character, and a single-line stamp built from it runs off
 * the page edge — a degradation nobody can see is the defect this replaces, not
 * a fix for it. Six is enough to name a personal name of ordinary length.
 */
const NAMED_PER_RUN = 6;

/**
 * The code points `font` can draw.
 *
 * Built once per document rather than once per line: `getCharacterSet()`
 * assembles an array of every mapped code point — 1614 of them for the bundled
 * face — and a stamp asks about every character of every line it draws.
 */
export function coverageOf(font: PDFFont): ReadonlySet<number> {
	return new Set(font.getCharacterSet());
}

/**
 * Rewrites `text` so every character left in it is one `coverage` can draw,
 * naming in the rendering whatever it had to remove (spec §6.4).
 *
 * pdf-lib does not refuse a character the embedded face has no glyph for. It
 * draws `.notdef` and writes U+FFFF into the `ToUnicode` map, so `田中太郎`
 * becomes four identical boxes: no reader can tell which characters were lost,
 * no extractor can recover them, and a face whose `.notdef` is empty drops them
 * without a mark. On a per-recipient watermark that is the evidence value gone.
 *
 * Naming the run is what makes the loss legible: `[U+7530 U+4E2D]` cannot be
 * mistaken for part of a name, says exactly which characters the face could not
 * draw, and is itself drawable in any face. The two alternatives both produce
 * something that still reads as a name — transliteration substitutes a
 * different name into a document that exists to identify one person, and
 * per-character `?` is the defect this stamp already shipped once, when a
 * requester called `Šimon Čech` downloaded a PDF stamped `?imon ?ech`.
 *
 * Idempotent: the output is pure ASCII plus the characters that were already
 * drawable, so a line may be degraded field by field and then again as a whole.
 */
export function degradeToCoverage(text: string, coverage: ReadonlySet<number>): string {
	let out = '';
	let run: number[] = [];

	const flush = (): void => {
		if (run.length === 0) return;

		const named = run.slice(0, NAMED_PER_RUN).map(codePointName);
		const dropped = run.length - named.length;
		if (dropped > 0) named.push(`+${dropped}`);

		out += `[${named.join(' ')}]`;
		run = [];
	};

	// Iterating the string, not its UTF-16 units: an astral character is one
	// code point the face either has or has not, and splitting it into surrogates
	// would name a pair of halves that mean nothing to a reader.
	for (const char of text) {
		const code = char.codePointAt(0)!;
		if (coverage.has(code)) {
			flush();
			out += char;
		} else {
			run.push(code);
		}
	}

	flush();
	return out;
}

/** The smallest size a line is drawn at: below it a stamp that names someone names nobody legibly. */
export const MIN_LEGIBLE_SIZE = 6;

/**
 * The largest size at or below `preferred` at which `text` fits `width`, but never below
 * `MIN_LEGIBLE_SIZE`: a line too long for that runs off the edge instead of shrinking to a hairline.
 *
 * Degrading lengthens — `[U+5317 U+4EAC …]` is several times the width of the
 * characters it replaces — and a stamp draws single lines at a fixed x with no
 * wrapping. Without this, a degraded line would leave the page and be less
 * visible than the boxes it replaced.
 *
 * A glyph advance scales linearly with size, so the ratio is exact and no search
 * is needed. An empty line reports zero width and keeps the preferred size.
 */
export function fitSize(font: PDFFont, text: string, preferred: number, width: number): number {
	const natural = font.widthOfTextAtSize(text, preferred);
	if (natural <= width) return preferred;

	return Math.max(MIN_LEGIBLE_SIZE, (preferred * width) / natural);
}

function codePointName(code: number): string {
	return `U+${code.toString(16).toUpperCase().padStart(4, '0')}`;
}
