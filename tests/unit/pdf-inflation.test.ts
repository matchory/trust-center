import { crc32, deflateSync } from 'node:zlib';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import {
	assertPdfInflationWithinBounds,
	PdfInflationRefused
} from '../../src/lib/server/pdf/inflation';
import { blankPdf, textPdf } from '../helpers/pdf';

const MB = 1024 * 1024;
/** Every fixture's compressed stream inflates to twice this bound. */
const BOUND = MB;

/** One page, plus one stream object written as given: `dict` and `data` are the case under test. */
function pdfWith(dict: string, data: Uint8Array, keyword = 'stream\n'): Uint8Array {
	const objects = [
		Buffer.from('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'),
		Buffer.from('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n'),
		Buffer.from('3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>\nendobj\n'),
		Buffer.concat([
			Buffer.from(`4 0 obj\n<< ${dict} /Length ${data.length} >>\n${keyword}`),
			data,
			Buffer.from('\nendstream\nendobj\n')
		])
	];
	return new Uint8Array(
		Buffer.concat([
			Buffer.from('%PDF-1.7\n'),
			...objects,
			Buffer.from('trailer\n<< /Size 5 /Root 1 0 R >>\n%%EOF\n')
		])
	);
}

const flate = (bytes: number) => new Uint8Array(deflateSync(Buffer.alloc(bytes, 0x20)));
const refused = (pdf: Uint8Array) =>
	expect(assertPdfInflationWithinBounds(pdf, BOUND)).rejects.toBeInstanceOf(PdfInflationRefused);

/** A white RGB PNG, so pdf-lib writes the image XObject a real producer would. */
function whitePng(side: number): Uint8Array {
	const chunk = (type: string, data: Buffer) => {
		const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
		const length = Buffer.alloc(4);
		length.writeUInt32BE(data.length);
		const crc = Buffer.alloc(4);
		crc.writeUInt32BE(crc32(body));
		return Buffer.concat([length, body, crc]);
	};
	const header = Buffer.alloc(13);
	header.writeUInt32BE(side, 0);
	header.writeUInt32BE(side, 4);
	header.set([8, 2, 0, 0, 0], 8);
	const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(side * 3, 0xff)]);
	const pixels = Buffer.concat(Array.from({ length: side }, () => row));
	return new Uint8Array(
		Buffer.concat([
			Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
			chunk('IHDR', header),
			chunk('IDAT', deflateSync(pixels)),
			chunk('IEND', Buffer.alloc(0))
		])
	);
}

describe('assertPdfInflationWithinBounds', () => {
	it('accepts what pdf-lib writes: object streams, content and fonts', async () => {
		await expect(assertPdfInflationWithinBounds(await blankPdf(3), BOUND)).resolves.toBeUndefined();
		const text = await textPdf([{ text: 'Vertraulich', size: 20 }]);
		await expect(assertPdfInflationWithinBounds(text, BOUND)).resolves.toBeUndefined();
	});

	it('refuses a stream that inflates past the bound', async () => {
		await refused(pdfWith('/Filter /FlateDecode', flate(2 * BOUND)));
	});

	it('does not count an image, so a report of screenshots is not refused for its pixels', async () => {
		const pdf = await PDFDocument.create();
		const image = await pdf.embedPng(whitePng(1000)); // 3 MB of pixels
		pdf.addPage().drawImage(image, { x: 0, y: 0, width: 100, height: 100 });
		await expect(assertPdfInflationWithinBounds(await pdf.save(), BOUND)).resolves.toBeUndefined();

		const dict = '/Type /XObject /Subtype /Image /Width 1 /Height 1 /Filter /FlateDecode';
		await expect(
			assertPdfInflationWithinBounds(pdfWith(dict, flate(2 * BOUND)), BOUND)
		).resolves.toBeUndefined();
	});

	it('counts an image that is not one beyond doubt', async () => {
		// pdf-lib decodes by `/Type`: an object stream that also calls itself an image is still one.
		await refused(pdfWith('/Type /ObjStm /Subtype /Image /Filter /FlateDecode', flate(2 * BOUND)));
		// A string could hide the key that makes it one.
		await refused(pdfWith('/Subtype /Image /Note (x) /Filter /FlateDecode', flate(2 * BOUND)));
		await refused(pdfWith('/Subtype /Im#61ge /Filter /FlateDecode', flate(2 * BOUND)));
	});

	it('counts an object stream behind an object header the libraries never read', async () => {
		const bomb = flate(2 * BOUND);
		const objStm = '/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode';
		// In a comment, and as tokens pdfjs skips inside a dictionary.
		await refused(pdfWith(`${objStm} % 9 0 obj\n/Subtype /Image`, bomb));
		await refused(pdfWith(`${objStm} endobj\n9 0 obj\n<< /Subtype /Image >>`, bomb));
		// After the real dictionary has closed, in a comment before the keyword.
		await refused(pdfWith(objStm, bomb, '% 9 0 obj << /Subtype /Image >>\nstream\n'));
	});

	it('reads a long run of digits before many streams in linear time', async () => {
		const unit = Buffer.from(`${'1'.repeat(4090)}\nstream\nx\x9c\x03\x00\n`, 'latin1');
		const pdf = new Uint8Array(Buffer.concat(Array.from({ length: 2000 }, () => unit)));

		const started = performance.now();
		await assertPdfInflationWithinBounds(pdf, BOUND);
		expect(performance.now() - started).toBeLessThan(2_000);
	});

	it('does not read a filter name into the bytes of an image', async () => {
		const jpeg = Buffer.from('\xff\xd8\xff\xe0 /RL \x00 /A85\n /LZW] /AHx> \xff\xd9', 'latin1');
		const dict = '/Type /XObject /Subtype /Image /Width 1 /Height 1 /Filter /DCTDecode';
		await expect(
			assertPdfInflationWithinBounds(pdfWith(dict, new Uint8Array(jpeg)), BOUND)
		).resolves.toBeUndefined();
	});

	it('reads `/F` as pdfjs does, a filter when it names one', async () => {
		const small = flate(10);
		await refused(pdfWith('/F /LZWDecode', small));
		await refused(pdfWith('/F [/FlateDecode % a comment\n /LZWDecode]', small));
		const pointedAt = (object: string, dict: string) =>
			new Uint8Array(
				Buffer.concat([Buffer.from(`9 0 obj\n${object}\nendobj\n`), pdfWith(dict, small)])
			);
		await refused(pointedAt('/LZWDecode', '/F 9 0 R'));
		// An embedded file's specification, which is not a filter.
		await expect(
			assertPdfInflationWithinBounds(
				pointedAt('<< /Type /EmbeddedFile >>', '/EF << /F 9 0 R >> /Filter /FlateDecode'),
				BOUND
			)
		).resolves.toBeUndefined();
		await expect(
			assertPdfInflationWithinBounds(pdfWith('/F 4 /Filter /FlateDecode', small), BOUND)
		).resolves.toBeUndefined();
	});

	it('counts a stream where pdfjs starts it, after the rest of the keyword line', async () => {
		await refused(pdfWith('/Filter /FlateDecode', flate(2 * BOUND), 'stream  \n'));
	});

	it('refuses filters it cannot count, escaped or named indirectly', async () => {
		const small = flate(10);
		await refused(pdfWith('/Filter /LZWDecode', small));
		await refused(pdfWith('/Filter /LZW#44ecode', small));
		await refused(pdfWith('/Filter [/ASCII85Decode /FlateDecode]', small));
		await refused(pdfWith('/Filter 9 0 R', small));
		await refused(pdfWith('/Filter [/FlateDecode /FlateDecode]', small));
	});

	it('refuses a stream with a zlib header that does not decode', async () => {
		await refused(pdfWith('/Filter /FlateDecode', new Uint8Array([0x78, 0x9c, 0xff, 0xff, 0xff])));
	});
});
