import { PDFDocument, type PDFFont } from 'pdf-lib';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { parseAgreementBody } from '../../src/lib/markdown/subset';
import { drawnText } from '../helpers/pdf';
import { embedFace, embedFaces } from '../../src/lib/server/pdf/fonts';
import { layoutAgreement } from '../../src/lib/server/pdf/layout';

const FONT_DIR = './assets/fonts';

/** `PAGE[0] - MARGIN.side * 2` and `BODY.size` of the engine. */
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
		// pdf-lib's standard fonts are WinAnsi-only and cannot represent these names.
		const { bytes } = await render('Signed by Łukasz Şule Čech.');
		expect(await drawnText(bytes)).toContain('Łukasz');
	});

	it('wraps a long paragraph rather than running off the page', async () => {
		const { bytes } = await render('word '.repeat(400).trim());
		const drawn = await drawnText(bytes);
		expect(drawn.split('\n').every((line) => line.length < 200)).toBe(true);
	});

	it('measures a word once however often the agreement repeats it', async () => {
		const pdf = await PDFDocument.create();
		const faces = await embedFaces(pdf, FONT_DIR);
		const measured = vi.spyOn(faces.regular, 'widthOfTextAtSize');

		layoutAgreement(pdf, parseAgreementBody('confidential '.repeat(400).trim()), faces, {
			title: 'Agreement'
		});

		expect(measured.mock.calls.filter(([text]) => text === 'confidential')).toHaveLength(1);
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
 * pdf-lib draws `.notdef` for a missing glyph and writes U+FFFF into the `ToUnicode` map, so the
 * absence of U+FFFF is the proof.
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
		// Bold and italic are separate embedded subsets, each with its own coverage.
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
		// U+000A is outside the face's coverage, so degrading a whole line would draw `[U+000A]`.
		const { bytes } = await render('first line\nsecond line');
		const drawn = await drawnText(bytes);

		expect(drawn).not.toContain('U+000A');
		expect(drawn).toContain('first line');
		expect(drawn).toContain('second line');
	});

	it('never breaks a bracketed escape across two lines', async () => {
		const { bytes } = await render(`本契約は締結する。${'田中太郎 '.repeat(60)}`);
		const drawn = await drawnText(bytes);

		expect(drawn).toContain('[');
		for (const line of drawn.split('\n')) {
			expect(line.split('[')).toHaveLength(line.split(']').length);
		}
	});

	it('keeps every degraded line inside the measured column', async () => {
		// Degrading lengthens a word, so a width measured before it is wrong. Short words on purpose:
		// only a line built of several escapes shows it.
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
		// One escape measures 231pt, wider than the column twenty levels deep, so it breaks at code
		// points.
		const levels = 20;
		const { bytes } = await render(
			Array.from({ length: levels }, (_, index) =>
				index === levels - 1
					? `${' '.repeat(index * 2)}- 田中太郎田中太郎田中太郎`
					: `${' '.repeat(index * 2)}- level ${index}`
			).join('\n')
		);

		const drawn = await drawnText(bytes);
		const available = COLUMN - levels * 18;

		expect(drawn).toContain('[U+7530 U+4E2D U+592A ');
		for (const line of drawn.split('\n').filter((candidate) => candidate.includes('U+'))) {
			expect(regular.widthOfTextAtSize(line, BODY_SIZE)).toBeLessThanOrEqual(available);
		}
	});
});
