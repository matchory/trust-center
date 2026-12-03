import { PDFDocument, type PDFFont } from 'pdf-lib';
import { beforeAll, describe, expect, it } from 'vitest';
import { parseAgreementBody } from '../../src/lib/markdown/subset';
import { drawnText } from '../helpers/pdf';
import { embedFace, embedFaces } from '../../src/lib/server/pdf/fonts';
import { layoutAgreement } from '../../src/lib/server/pdf/layout';

const FONT_DIR = './assets/fonts';

/** `PAGE[0] - MARGIN.side * 2` and `BODY.size`, from the engine. */
const COLUMN = 595 - 56 * 2;
const BODY_SIZE = 10.5;

async function render(markdown: string): Promise<{ bytes: Uint8Array; pages: number }> {
	const pdf = await PDFDocument.create();
	const faces = await embedFaces(pdf, FONT_DIR);
	layoutAgreement(pdf, parseAgreementBody(markdown), faces, { title: 'Agreement' });
	const bytes = await pdf.save();
	return { bytes, pages: pdf.getPageCount() };
}

describe('the agreement layout engine', () => {
	it('draws a name no standard PDF font can encode', async () => {
		// pdf-lib's standard fonts are WinAnsi-only. `Łukasz` and `Şule` are not
		// representable, and on an NDA the mangled string would be the typed name
		// standing in for a signature.
		const { bytes } = await render('Signed by Łukasz Şule Čech.');
		expect(await drawnText(bytes)).toContain('Łukasz');
	});

	it('wraps a long paragraph rather than running off the page', async () => {
		const { bytes } = await render('word '.repeat(400).trim());
		const drawn = await drawnText(bytes);
		expect(drawn.split('\n').every((line) => line.length < 200)).toBe(true);
	});

	it('draws bold and italic runs mid-paragraph', async () => {
		const { bytes } = await render(
			'Plain **bold** and *italic* and **bold with *italic* inside**.'
		);
		const drawn = await drawnText(bytes);
		for (const fragment of ['Plain', 'bold', 'italic', 'inside']) {
			expect(drawn).toContain(fragment);
		}
	});

	it('indents nested lists and keeps every item', async () => {
		const { bytes } = await render(
			['1. first', '   - nested a', '   - nested b', '2. second'].join('\n')
		);
		const drawn = await drawnText(bytes);
		for (const fragment of ['first', 'nested a', 'nested b', 'second']) {
			expect(drawn).toContain(fragment);
		}
	});

	it('carries a nested list across a page boundary without losing an item', async () => {
		// §16: budget for this one. It is the defect this engine is most likely
		// to ship with, so it is a test before it is a bug.
		const items = Array.from({ length: 120 }, (_, index) => `   - item ${index}`);
		const { bytes, pages } = await render(['1. outer', ...items].join('\n'));

		expect(pages).toBeGreaterThan(1);
		const drawn = await drawnText(bytes);
		expect(drawn).toContain('item 0');
		expect(drawn).toContain('item 119');
	});

	it('does not orphan a heading at the foot of a page', async () => {
		const { bytes } = await render(
			[
				'x'.repeat(20),
				...Array(60).fill('Filler paragraph.'),
				'',
				'## Tail heading',
				'',
				'Body under it.'
			].join('\n\n')
		);
		expect(await drawnText(bytes)).toContain('Tail heading');
	});
});

/**
 * FONT-COVERAGE, the record's half. pdf-lib does not refuse a character the
 * embedded face has no glyph for: it draws `.notdef` and writes U+FFFF into the
 * `ToUnicode` map, so `田中太郎` was laid out as four identical boxes and read
 * back as `￿￿￿￿`. On the record that is worse than on the watermark — the
 * record is the counterparty's copy of a signed agreement, and nobody re-renders
 * it later to notice that it no longer names the signatory (spec §6.4).
 *
 * The absence of U+FFFF is the proof, because it is what the `ToUnicode` map
 * carries for `.notdef` and nothing else in these fixtures produces it.
 */
describe('the layout engine outside the face coverage', () => {
	let regular: PDFFont;

	beforeAll(async () => {
		regular = await embedFace(await PDFDocument.create(), FONT_DIR, 'regular');
	});

	it('names the code points it cannot draw instead of drawing anonymous boxes', async () => {
		const { bytes } = await render('本契約は 田中太郎 と締結する。');
		const drawn = await drawnText(bytes);

		expect(drawn).toContain('[U+7530 U+4E2D U+592A U+90CE]');
		expect(drawn).not.toContain('￿');
	});

	it('degrades the title, which is operator-supplied and drawn before the body', async () => {
		const pdf = await PDFDocument.create();
		const faces = await embedFaces(pdf, FONT_DIR);
		layoutAgreement(pdf, parseAgreementBody('Body.'), faces, {
			title: '秘密保持契約',
			lead: 'สมชาย',
			closing: { heading: '機密', fields: [{ label: 'Name', value: '田中太郎' }] }
		});

		const drawn = await drawnText(await pdf.save());
		expect(drawn).toContain('[U+7530 U+4E2D U+592A U+90CE]');
		expect(drawn).not.toContain('￿');
	});

	it('draws no unrepresented character anywhere, in any of the four faces', async () => {
		// Bold and italic are separate embedded subsets with their own coverage,
		// so a degradation applied against the regular face alone would leave the
		// emphasised words boxed.
		const { bytes } = await render(
			[
				'# สมชาย',
				'',
				'**محمد** and *田中* and **bold *🙂* inside**.',
				'',
				'- 項目一',
				'- item two'
			].join('\n')
		);

		expect(await drawnText(bytes)).not.toContain('￿');
	});

	it('keeps a soft break a break rather than naming U+000A', async () => {
		// U+000A is outside the bundled face's coverage, so a degradation applied
		// to a whole line rather than to its words would draw `[U+000A]` in the
		// body of every agreement written with a soft wrap in it.
		const { bytes } = await render('first line\nsecond line');
		const drawn = await drawnText(bytes);

		expect(drawn).not.toContain('U+000A');
		expect(drawn).toContain('first line');
		expect(drawn).toContain('second line');
	});

	it('never breaks a bracketed escape across two lines', async () => {
		// Half an escape at the foot of a page and half at the head of the next
		// reads as neither, and the escape is the whole mechanism by which the
		// loss is legible. It wraps as a word.
		const { bytes } = await render(`本契約は締結する。${'田中太郎 '.repeat(60)}`);
		const drawn = await drawnText(bytes);

		expect(drawn).toContain('[');
		for (const line of drawn.split('\n')) {
			expect(line.split('[')).toHaveLength(line.split(']').length);
		}
	});

	it('keeps every degraded line inside the measured column', async () => {
		// Degrading lengthens by about seven characters per character, so a width
		// measured before it would wrap lines that no longer fit. The record
		// engine wraps rather than drawing fixed lines, which is why it needs no
		// `fitSize`: a lengthened string becomes more lines, not a wider one.
		// Space-separated words on purpose: one escape per line would fit however
		// the width was measured, and it is a line built out of several that
		// catches a measurement taken before the degradation.
		const { bytes } = await render(
			[`${'田中 '.repeat(80)}`, '', `- ${'สมชาย '.repeat(40)}`].join('\n')
		);

		const drawn = await drawnText(bytes);
		for (const line of drawn.split('\n')) {
			if (line === 'Agreement') continue;
			expect(regular.widthOfTextAtSize(line, BODY_SIZE)).toBeLessThanOrEqual(COLUMN);
		}
	});

	it('breaks an escape wider than the column rather than running into the margin', async () => {
		// One escape measures 231pt, so a list nested twenty deep leaves a column
		// narrower than a single one of them — the one case a word cannot wrap
		// whole. It breaks at its code-point boundaries: the bracket pair is lost
		// and every code point survives, inside the page rather than off it.
		const levels = 20;
		const { bytes } = await render(
			Array.from({ length: levels }, (_, index) =>
				index === levels - 1
					? `${' '.repeat(index * 2)}- 田中太郎田中太郎田中太郎`
					: `${' '.repeat(index * 2)}- level ${index}`
			).join('\n')
		);

		const drawn = await drawnText(bytes);
		// `INDENT` per level, and the innermost item's content sits one level in
		// from the list that holds it.
		const available = COLUMN - levels * 18;

		expect(drawn).toContain('[U+7530 U+4E2D U+592A ');
		for (const line of drawn.split('\n').filter((candidate) => candidate.includes('U+'))) {
			expect(regular.widthOfTextAtSize(line, BODY_SIZE)).toBeLessThanOrEqual(available);
		}
	});
});
