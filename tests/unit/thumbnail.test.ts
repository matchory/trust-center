import { loadImage } from '@napi-rs/canvas';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import { renderPdfThumbnail, THUMBNAIL_WIDTH } from '../../src/lib/server/content/thumbnail';

async function pdf(size: [number, number], pages = 1): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	const font = await doc.embedFont(StandardFonts.Helvetica);
	for (let n = 0; n < pages; n++) {
		doc.addPage(size).drawText(`Page ${n + 1}`, { x: 40, y: size[1] - 80, size: 32, font });
	}
	return doc.save();
}

async function dimensions(image: Uint8Array): Promise<{ width: number; height: number }> {
	const { width, height } = await loadImage(Buffer.from(image));
	return { width, height };
}

const text = (image: Uint8Array, from: number, to: number) =>
	new TextDecoder().decode(image.subarray(from, to));

describe('renderPdfThumbnail', () => {
	it('draws the first page as a WebP of the thumbnail width', async () => {
		const bytes = await pdf([595, 842], 3);
		const image = (await renderPdfThumbnail(bytes))!;

		expect(text(image, 0, 4)).toBe('RIFF');
		expect(text(image, 8, 12)).toBe('WEBP');
		expect(await dimensions(image)).toEqual({ width: THUMBNAIL_WIDTH, height: 679 });
	});

	it('leaves the bytes it was given readable', async () => {
		const bytes = await pdf([595, 842]);
		const before = bytes.slice();
		await renderPdfThumbnail(bytes);
		expect(bytes).toEqual(before);
	});

	it('cuts a page far taller than it is wide', async () => {
		const image = (await renderPdfThumbnail(await pdf([200, 4000])))!;
		expect(await dimensions(image)).toEqual({ width: THUMBNAIL_WIDTH, height: 960 });
	});

	it('is null for bytes that are no PDF', async () => {
		expect(await renderPdfThumbnail(new TextEncoder().encode('%PDF-1.7 nothing here'))).toBeNull();
	});
});
