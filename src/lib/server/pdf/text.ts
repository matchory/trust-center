import type { PDFFont } from 'pdf-lib';

/** Each name takes about seven characters, so an uncapped run would leave the page. */
const NAMED_PER_RUN = 6;

export function coverageOf(font: PDFFont): ReadonlySet<number> {
	return new Set(font.getCharacterSet());
}

/** pdf-lib draws a missing glyph as an anonymous box, so undrawable characters are named instead. */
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

export const MIN_LEGIBLE_SIZE = 6;

/** Below `MIN_LEGIBLE_SIZE` the line runs off the edge instead of shrinking further. */
export function fitSize(font: PDFFont, text: string, preferred: number, width: number): number {
	const natural = font.widthOfTextAtSize(text, preferred);
	if (natural <= width) return preferred;

	return Math.max(MIN_LEGIBLE_SIZE, (preferred * width) / natural);
}

function codePointName(code: number): string {
	return `U+${code.toString(16).toUpperCase().padStart(4, '0')}`;
}
