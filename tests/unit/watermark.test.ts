import { PDFDocument, PDFName } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { stampPdf, type WatermarkRecipient } from '../../src/lib/server/delivery/watermark';
import { PdfInflationRefused } from '../../src/lib/server/pdf/inflation';
import { blankPdf, drawnText } from '../helpers/pdf';

const FONT_DIR = './assets/fonts';
const DELIVERY_ID = '0123456789abcdef0123456789abcdef';
const BOUND = 64 * 1024 * 1024;

const recipient = {
	name: 'A Person',
	company: 'Acme GmbH',
	email: 'a.person@acme.example',
	at: new Date('2026-08-29T10:00:00Z'),
	notice: 'Confidential — provided under access grant.'
};

async function stamp(source: Uint8Array, who: WatermarkRecipient, maxInflatedBytes = BOUND) {
	const { bytes } = await stampPdf({
		source,
		fontDir: FONT_DIR,
		recipient: who,
		deliveryId: DELIVERY_ID,
		maxInflatedBytes
	});
	return bytes;
}

describe('stampPdf', () => {
	it('returns a valid PDF with the same page count', async () => {
		const stamped = await stamp(await blankPdf(3), recipient);
		const reloaded = await PDFDocument.load(stamped);

		expect(reloaded.getPageCount()).toBe(3);
	});

	it('embeds the recipient identity in the document text', async () => {
		const drawn = await drawnText(await stamp(await blankPdf(1), recipient));

		expect(drawn).toContain('Acme GmbH');
		expect(drawn).toContain('a.person@acme.example');
		expect(drawn).toContain('A Person');
	});

	it('produces different bytes for different recipients', async () => {
		const source = await blankPdf(1);
		const a = await stamp(source, recipient);
		const b = await stamp(source, { ...recipient, email: 'other@acme.example' });

		expect(Buffer.from(a).equals(Buffer.from(b))).toBe(false);
	});

	it('rejects bytes that are not a PDF rather than emitting a broken file', async () => {
		await expect(stamp(new Uint8Array([1, 2, 3]), recipient)).rejects.toThrow();
	});

	it('produces a larger file than it was given', async () => {
		const source = await blankPdf(1);
		const stamped = await stamp(source, recipient);

		expect(stamped.byteLength).toBeGreaterThan(source.byteLength);
	});

	it('stamps a name outside WinAnsi without mangling it', async () => {
		const stamped = await stamp(await blankPdf(), {
			name: 'Šimon Čech',
			company: 'Firma s.r.o.',
			email: 'simon@firma.example',
			at: new Date('2026-06-01T00:00:00Z'),
			notice: 'Vertraulich'
		});

		expect(await drawnText(stamped)).toContain('Šimon Čech');
	});

	it('draws the fully representable stamp exactly as it always did', async () => {
		const drawn = await drawnText(await stamp(await blankPdf(1), recipient));

		expect(drawn.split('\n')).toContain(
			'A Person · Acme GmbH · a.person@acme.example · 2026-08-29 10:00:00 UTC'
		);
	});

	it('degrades a name beyond the face coverage instead of failing the download', async () => {
		const stamped = await stamp(await blankPdf(2), {
			name: '田中太郎',
			company: '株式会社アクメ',
			email: 'tanaka@acme.example',
			at: new Date('2026-06-01T00:00:00Z'),
			notice: '機密'
		});

		const drawn = await drawnText(stamped);
		expect((await PDFDocument.load(stamped)).getPageCount()).toBe(2);
		expect(drawn).toContain('[U+7530 U+4E2D U+592A U+90CE]');
		expect(drawn).toContain('[U+6A5F U+5BC6]');
		expect(drawn).toContain('tanaka@acme.example');
	});

	it('keeps the part of a name the face can draw', async () => {
		const drawn = await drawnText(
			await stamp(await blankPdf(), { ...recipient, name: 'Li 李 Wei' })
		);

		expect(drawn).toContain('Li [U+674E] Wei');
	});

	it('draws no character the face has no glyph for', async () => {
		// U+FFFF is what pdf-lib's `ToUnicode` map carries for `.notdef`, so its absence proves that
		// nothing was lost.
		const drawn = await drawnText(
			await stamp(await blankPdf(), {
				...recipient,
				name: 'สมชาย',
				company: 'محمد',
				notice: '🙂'
			})
		);

		expect(drawn).not.toContain('￿');
	});

	it('still attributes the file when the name degrades to nothing drawable', async () => {
		const drawn = await drawnText(await stamp(await blankPdf(), { ...recipient, name: '' }));

		expect(drawn).toContain('a.person · Acme GmbH · a.person@acme.example');
	});

	it('stamps every page, not only the first', async () => {
		const drawn = await drawnText(await stamp(await blankPdf(3), recipient));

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

		await expect(stamp(bytes, recipient, 1024 * 1024)).rejects.toBeInstanceOf(PdfInflationRefused);
		await expect(stamp(bytes, recipient)).resolves.toBeInstanceOf(Uint8Array);
	});
});
