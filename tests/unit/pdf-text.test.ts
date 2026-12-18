import { PDFDocument, type PDFFont } from 'pdf-lib';
import { beforeAll, describe, expect, it } from 'vitest';
import { embedFace } from '../../src/lib/server/pdf/fonts';
import {
	coverageOf,
	degradeToCoverage,
	fitSize,
	MIN_LEGIBLE_SIZE
} from '../../src/lib/server/pdf/text';

const FONT_DIR = './assets/fonts';

let font: PDFFont;
let coverage: ReadonlySet<number>;

beforeAll(async () => {
	// The bundled face — Latin, Latin Extended, Greek and Cyrillic. Nothing in
	// these tests may assume a coverage the shipped default does not have.
	font = await embedFace(await PDFDocument.create(), FONT_DIR, 'regular');
	coverage = coverageOf(font);
});

describe('coverageOf', () => {
	it('covers the scripts the bundled face claims and not the ones it does not', () => {
		expect(coverage.has('Š'.codePointAt(0)!)).toBe(true);
		expect(coverage.has('Ж'.codePointAt(0)!)).toBe(true);
		expect(coverage.has('ώ'.codePointAt(0)!)).toBe(true);
		expect(coverage.has('田'.codePointAt(0)!)).toBe(false);
		expect(coverage.has('🙂'.codePointAt(0)!)).toBe(false);
	});
});

describe('degradeToCoverage', () => {
	it('leaves text the face can draw exactly as it was', () => {
		// The regression that matters most: the overwhelming majority of stamps
		// are fully representable and must be untouched, character for character.
		for (const text of ['A Person', 'Šimon Čech', 'Γιώργος Π.', 'Иван', '']) {
			expect(degradeToCoverage(text, coverage)).toBe(text);
		}
	});

	it('names the code point the face cannot draw and keeps the rest', () => {
		expect(degradeToCoverage('Li 李 Wei', coverage)).toBe('Li [U+674E] Wei');
	});

	it('groups a run of unrepresentable characters into one bracket', () => {
		expect(degradeToCoverage('田中太郎', coverage)).toBe('[U+7530 U+4E2D U+592A U+90CE]');
	});

	it('summarises a run longer than it will name rather than growing without bound', () => {
		// A footer that runs off the page edge is a degradation nobody can see,
		// which is the defect this replaces rather than a fix for it.
		expect(degradeToCoverage('田中太郎田中太郎田中太郎', coverage)).toBe(
			'[U+7530 U+4E2D U+592A U+90CE U+7530 U+4E2D +6]'
		);
	});

	it('names an astral code point once, not as two surrogates', () => {
		expect(degradeToCoverage('🙂', coverage)).toBe('[U+1F642]');
	});

	it('produces text the face can draw, for every sample', () => {
		for (const text of ['田中太郎', 'Li 李 Wei', '🙂', 'สมชาย', 'محمد']) {
			const degraded = degradeToCoverage(text, coverage);
			for (const char of degraded) expect(coverage.has(char.codePointAt(0)!)).toBe(true);
		}
	});

	it('is idempotent, so a line may be degraded field by field and then whole', () => {
		for (const text of ['田中太郎', 'Li 李 Wei', 'A Person']) {
			const once = degradeToCoverage(text, coverage);
			expect(degradeToCoverage(once, coverage)).toBe(once);
		}
	});
});

describe('fitSize', () => {
	it('keeps the preferred size when the text already fits', () => {
		expect(fitSize(font, 'Acme GmbH', 42, 1000)).toBe(42);
		expect(fitSize(font, '', 42, 100)).toBe(42);
	});

	it('shrinks until the text fits the width it is given', () => {
		const text = '[U+5317 U+4EAC U+7CBE U+5BC6 U+673A U+68B0 +4]';
		const size = fitSize(font, text, 42, 500);

		expect(size).toBeLessThan(42);
		expect(font.widthOfTextAtSize(text, size)).toBeLessThanOrEqual(500);
	});

	it('stops at the legible minimum and lets the line run past the width instead', () => {
		// A typed name long enough to shrink the footer to a hairline unnamed its own recipient (F-27).
		expect(fitSize(font, 'W'.repeat(200), 7, 500)).toBe(MIN_LEGIBLE_SIZE);
	});
});
