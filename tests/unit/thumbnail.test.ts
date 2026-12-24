import { execFile } from 'node:child_process';
import { deflateSync } from 'node:zlib';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { describe, expect, it, vi } from 'vitest';
import { renderPdfThumbnail } from '../../src/lib/server/content/thumbnail';

vi.mock('node:child_process', async (original) => {
	const actual = await original<typeof import('node:child_process')>();
	return { ...actual, execFile: vi.fn(actual.execFile) };
});

const MB = 1024 * 1024;
const BOUND = 64 * MB;

async function pdf(size: [number, number], pages = 1): Promise<Uint8Array> {
	const doc = await PDFDocument.create();
	const font = await doc.embedFont(StandardFonts.Helvetica);
	for (let n = 0; n < pages; n++) {
		doc.addPage(size).drawText(`Page ${n + 1}`, { x: 40, y: size[1] - 80, size: 32, font });
	}
	return doc.save();
}

const stream = (dict: string, data: Buffer): (string | Buffer)[] => [
	`<< ${dict} /Length ${data.length} >>\nstream\n`,
	data,
	'\nendstream'
];

/** One A4 page whose objects 4 and up are the caller's. pdfjs rebuilds the missing xref table. */
function onePage(resources: string, ...objects: (string | Buffer)[][]): Uint8Array {
	const page = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << ${resources} >> >>`;
	const all = [
		['<< /Type /Catalog /Pages 2 0 R >>'],
		['<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
		[page],
		...objects
	];
	return new Uint8Array(
		Buffer.concat([
			Buffer.from('%PDF-1.4\n'),
			...all.flatMap((parts, index) => [
				Buffer.from(`${index + 1} 0 obj\n`),
				...parts.map((part) => (typeof part === 'string' ? Buffer.from(part, 'latin1') : part)),
				Buffer.from('\nendobj\n')
			]),
			Buffer.from('trailer\n<< /Root 1 0 R >>\n%%EOF\n')
		])
	);
}

const blankPageUnpackingTo = (bytes: number) =>
	onePage('', stream('/Filter /FlateDecode', deflateSync(Buffer.alloc(bytes, ' '))));

const pageFilledByBlackImage = (side: number) =>
	onePage(
		'/XObject << /Im0 5 0 R >>',
		stream('', Buffer.from('q 595 0 0 842 0 0 cm /Im0 Do Q')),
		stream(
			`/Type /XObject /Subtype /Image /Width ${side} /Height ${side} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`,
			deflateSync(Buffer.alloc(side * side))
		)
	);

async function dimensions(image: Uint8Array): Promise<{ width: number; height: number }> {
	const { width, height } = await loadImage(Buffer.from(image));
	return { width, height };
}

async function centreIsDark(image: Uint8Array): Promise<boolean> {
	const drawn = await loadImage(Buffer.from(image));
	const context = createCanvas(drawn.width, drawn.height).getContext('2d');
	context.drawImage(drawn, 0, 0);
	return context.getImageData(drawn.width / 2, drawn.height / 2, 1, 1).data[0]! < 128;
}

const text = (image: Uint8Array, from: number, to: number) =>
	new TextDecoder().decode(image.subarray(from, to));

describe('renderPdfThumbnail', () => {
	it('draws the first page as a WebP of the thumbnail width', async () => {
		const bytes = await pdf([595, 842], 3);
		const image = (await renderPdfThumbnail(bytes, BOUND))!;

		expect(text(image, 0, 4)).toBe('RIFF');
		expect(text(image, 8, 12)).toBe('WEBP');
		expect(await dimensions(image)).toEqual({ width: 480, height: 679 });
	});

	it('leaves the bytes it was given readable', async () => {
		const bytes = await pdf([595, 842]);
		const before = bytes.slice();
		await renderPdfThumbnail(bytes, BOUND);
		expect(bytes).toEqual(before);
	});

	it('cuts a page far taller than it is wide', async () => {
		const image = (await renderPdfThumbnail(await pdf([200, 4000]), BOUND))!;
		expect(await dimensions(image)).toEqual({ width: 480, height: 960 });
	});

	it('is null for bytes that are no PDF', async () => {
		expect(
			await renderPdfThumbnail(new TextEncoder().encode('%PDF-1.7 nothing here'), BOUND)
		).toBeNull();
	});

	it('does not hand pdfjs a file that unpacks past the bound', async () => {
		const bytes = blankPageUnpackingTo(2 * MB);
		expect(await renderPdfThumbnail(bytes, 4 * MB)).not.toBeNull();
		expect(await renderPdfThumbnail(bytes, MB)).toBeNull();
	});

	it('counts what an image stream unpacks to, whatever size it declares', async () => {
		const bytes = onePage(
			'/XObject << /Im0 5 0 R >>',
			stream('', Buffer.from('q 595 0 0 842 0 0 cm /Im0 Do Q')),
			stream(
				'/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode',
				deflateSync(Buffer.alloc(2 * MB))
			)
		);
		expect(await renderPdfThumbnail(bytes, 4 * MB)).not.toBeNull();
		expect(await renderPdfThumbnail(bytes, MB)).toBeNull();
	});

	it('draws an image, and leaves out one too large to decode', async () => {
		expect(await centreIsDark((await renderPdfThumbnail(pageFilledByBlackImage(64), BOUND))!)).toBe(
			true
		);
		expect(
			await centreIsDark((await renderPdfThumbnail(pageFilledByBlackImage(6400), BOUND))!)
		).toBe(false);
	});

	it('gives up on a page it cannot draw in time, and never holds the event loop', async () => {
		const side = 6300;
		const count = 30;
		const jpeg = createCanvas(side, side).toBuffer('image/jpeg', 50);
		const numbers = Array.from({ length: count }, (_, index) => index);
		const bytes = onePage(
			`/XObject << ${numbers.map((n) => `/Im${n} ${n + 5} 0 R`).join(' ')} >>`,
			stream('', Buffer.from(numbers.map((n) => `q 595 0 0 842 0 0 cm /Im${n} Do Q`).join('\n'))),
			...numbers.map(() =>
				stream(
					`/Type /XObject /Subtype /Image /Width ${side} /Height ${side} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`,
					jpeg
				)
			)
		);

		let last = performance.now();
		let longest = 0;
		const beat = setInterval(() => {
			const now = performance.now();
			longest = Math.max(longest, now - last);
			last = now;
		}, 20);
		try {
			expect(await renderPdfThumbnail(bytes, BOUND)).toBeNull();
			await new Promise((resolve) => setTimeout(resolve, 50));
		} finally {
			clearInterval(beat);
		}
		expect(longest).toBeLessThan(2_000);
	}, 30_000);

	it('draws the next file after a process that could not be started', async () => {
		const bytes = await pdf([595, 842]);
		vi.mocked(execFile).mockImplementationOnce(() => {
			throw new Error('spawn EMFILE');
		});
		expect(await renderPdfThumbnail(bytes, BOUND)).toBeNull();
		expect(await renderPdfThumbnail(bytes, BOUND)).not.toBeNull();
	});
});
