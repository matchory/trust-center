import { PDFDocument, PDFName } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { stampPdf } from '../../src/lib/server/delivery/watermark';
import { PdfInflationRefused } from '../../src/lib/server/pdf/inflation';
import { blankPdf, drawnText } from '../helpers/pdf';
import { expectNoSensitiveAttributes, recordingSpans } from '../helpers/telemetry';

const FONT_DIR = './assets/fonts';
const DELIVERY_ID = '0123456789abcdef0123456789abcdef';
/** Every stamp is bounded by what its content streams inflate to. */
const BOUND = 64 * 1024 * 1024;

const recipient = {
	name: 'A Person',
	company: 'Acme GmbH',
	email: 'a.person@acme.example',
	at: new Date('2026-08-29T10:00:00Z'),
	notice: 'Confidential — provided under access grant.'
};

const spans = recordingSpans();

describe('stampPdf', () => {
	it('returns a valid PDF with the same page count', async () => {
		const stamped = await stampPdf(await blankPdf(3), FONT_DIR, recipient, DELIVERY_ID, BOUND);
		const reloaded = await PDFDocument.load(stamped);

		expect(reloaded.getPageCount()).toBe(3);
	});

	it('embeds the recipient identity in the document text', async () => {
		const drawn = await drawnText(
			await stampPdf(await blankPdf(1), FONT_DIR, recipient, DELIVERY_ID, BOUND)
		);

		expect(drawn).toContain('Acme GmbH');
		expect(drawn).toContain('a.person@acme.example');
		expect(drawn).toContain('A Person');
	});

	it('produces different bytes for different recipients', async () => {
		// The whole point of a per-recipient watermark: two copies of the same
		// document must not be interchangeable.
		const source = await blankPdf(1);
		const a = await stampPdf(source, FONT_DIR, recipient, DELIVERY_ID, BOUND);
		const b = await stampPdf(
			source,
			FONT_DIR,
			{ ...recipient, email: 'other@acme.example' },
			DELIVERY_ID,
			BOUND
		);

		expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false);
	});

	it('rejects bytes that are not a PDF rather than emitting a broken file', async () => {
		await expect(
			stampPdf(new Uint8Array([1, 2, 3]), FONT_DIR, recipient, DELIVERY_ID, BOUND)
		).rejects.toThrow();
	});

	it('produces a larger file than it was given', async () => {
		// Cheap proof that content was actually added: a stamper that silently
		// returned its input would pass every assertion above this one.
		const source = await blankPdf(1);
		const stamped = await stampPdf(source, FONT_DIR, recipient, DELIVERY_ID, BOUND);

		expect(stamped.byteLength).toBeGreaterThan(source.byteLength);
	});

	it('stamps a name outside WinAnsi without mangling it', async () => {
		// Previously `Šimon Čech` was stamped `?imon ?ech` — the identical defect one
		// layer over from the record PDF, and on a document the requester keeps.
		const stamped = await stampPdf(
			await blankPdf(),
			FONT_DIR,
			{
				name: 'Šimon Čech',
				company: 'Firma s.r.o.',
				email: 'simon@firma.example',
				at: new Date('2026-06-01T00:00:00Z'),
				notice: 'Vertraulich'
			},
			DELIVERY_ID,
			BOUND
		);

		expect(await drawnText(stamped)).toContain('Šimon Čech');
	});

	it('draws the fully representable stamp exactly as it always did', async () => {
		// The degradation pass must be invisible on the overwhelming majority of
		// stamps: this is the whole footer, character for character.
		const drawn = await drawnText(
			await stampPdf(await blankPdf(1), FONT_DIR, recipient, DELIVERY_ID, BOUND)
		);

		expect(drawn.split('\n')).toContain(
			'A Person · Acme GmbH · a.person@acme.example · 2026-08-29 10:00:00 UTC'
		);
	});

	it('degrades a name beyond the face coverage instead of failing the download', async () => {
		// FONT-COVERAGE: a CJK recipient used to be stamped as four identical
		// `.notdef` boxes reading back as U+FFFF — no auditor could tell which
		// characters were lost, and an operator face with an empty `.notdef`
		// would have dropped them silently (spec §6.4).
		const stamped = await stampPdf(
			await blankPdf(2),
			FONT_DIR,
			{
				name: '田中太郎',
				company: '株式会社アクメ',
				email: 'tanaka@acme.example',
				at: new Date('2026-06-01T00:00:00Z'),
				notice: '機密'
			},
			DELIVERY_ID,
			BOUND
		);

		const drawn = await drawnText(stamped);
		expect((await PDFDocument.load(stamped)).getPageCount()).toBe(2);
		expect(drawn).toContain('[U+7530 U+4E2D U+592A U+90CE]');
		expect(drawn).toContain('[U+6A5F U+5BC6]');
		expect(drawn).toContain('tanaka@acme.example');
	});

	it('keeps the part of a name the face can draw', async () => {
		const drawn = await drawnText(
			await stampPdf(
				await blankPdf(),
				FONT_DIR,
				{ ...recipient, name: 'Li 李 Wei' },
				DELIVERY_ID,
				BOUND
			)
		);

		expect(drawn).toContain('Li [U+674E] Wei');
	});

	it('draws no character the face has no glyph for', async () => {
		// U+FFFF is what pdf-lib's `ToUnicode` map carries for `.notdef`, so its
		// absence is the proof that nothing reached the page unrepresented.
		const drawn = await drawnText(
			await stampPdf(
				await blankPdf(),
				FONT_DIR,
				{
					...recipient,
					name: 'สมชาย',
					company: 'محمد',
					notice: '🙂'
				},
				DELIVERY_ID,
				BOUND
			)
		);

		expect(drawn).not.toContain('￿');
	});

	it('still attributes the file when the name degrades to nothing drawable', async () => {
		// A stamp naming a company and an address but nobody is worse than a
		// failed download: the email local part is the weaker identifier that is
		// always there.
		const drawn = await drawnText(
			await stampPdf(await blankPdf(), FONT_DIR, { ...recipient, name: '' }, DELIVERY_ID, BOUND)
		);

		expect(drawn).toContain('a.person · Acme GmbH · a.person@acme.example');
	});

	it('draws no more of a typed name than the bound, whatever is stored', async () => {
		// A row stored before the form had a bound is clipped rather than measured on every page.
		const drawn = await drawnText(
			await stampPdf(
				await blankPdf(),
				FONT_DIR,
				{ ...recipient, name: 'N'.repeat(5000) },
				DELIVERY_ID,
				BOUND
			)
		);

		expect(drawn).toContain('N'.repeat(200));
		expect(drawn).not.toContain('N'.repeat(201));
	});

	it('stamps every page, not only the first', async () => {
		// Cropping the stamped page out is the obvious attack on a first-page
		// watermark, so each page carries its own.
		const drawn = await drawnText(
			await stampPdf(await blankPdf(3), FONT_DIR, recipient, DELIVERY_ID, BOUND)
		);

		// Twice a page: the band and the footer.
		expect(drawn.split('a.person@acme.example').length - 1).toBe(6);
	});
});

describe('stampPdf bound', () => {
	it('refuses page content that inflates past the bound before holding it', async () => {
		const pdf = await PDFDocument.create();
		const page = pdf.addPage();
		const spaces = new Uint8Array(4 * 1024 * 1024).fill(0x20);
		page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.flateStream(spaces)));
		const bytes = await pdf.save();

		await expect(
			stampPdf(bytes, FONT_DIR, recipient, DELIVERY_ID, 1024 * 1024)
		).rejects.toBeInstanceOf(PdfInflationRefused);
		await expect(stampPdf(bytes, FONT_DIR, recipient, DELIVERY_ID, BOUND)).resolves.toBeInstanceOf(
			Uint8Array
		);
	});
});

describe('stampPdf telemetry', () => {
	// The slowest thing this application does on a request path, and the only
	// one that buffers a whole file — so it is worth its own span. It is also
	// the span with the most dangerous neighbours: `recipient` carries a name,
	// a company and an email, and every one of them is forbidden (spec §8).
	it('emits a span with the page count and nothing about the recipient', async () => {
		await stampPdf(await blankPdf(3), FONT_DIR, recipient, DELIVERY_ID, BOUND);

		const finished = spans();
		expect(finished).toHaveLength(1);
		expect(finished[0]?.name).toBe('document watermark');
		expect(finished[0]?.attributes['document.pages']).toBe(3);
		expectNoSensitiveAttributes(finished[0], 'Acme', 'A Person');
	});
});
