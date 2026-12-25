import { deflateSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { PdfWorkerFailed, runPdfJob } from '../../src/lib/server/pdf/pool';
import { checkPdfUpload, readUpload } from '../../src/lib/server/upload';
import { objectStreamPdf } from '../helpers/bombs';
import { largePdf } from '../helpers/large-pdf';
import { blankPdf, onePage, pdfUnpackingTo, stream } from '../helpers/pdf';

vi.mock('../../src/lib/server/pdf/pool', async (original) => {
	const actual = await original<typeof import('../../src/lib/server/pdf/pool')>();
	return { ...actual, runPdfJob: vi.fn(actual.runPdfJob) };
});

function formWith(file: File): FormData {
	const data = new FormData();
	data.set('file', file);
	return data;
}

const opts = { maxBytes: 1024, allowedTypes: ['application/pdf'] };

describe('readUpload', () => {
	it('accepts an allowed type within the size limit', async () => {
		const file = new File([new Uint8Array(10)], 'avv.pdf', { type: 'application/pdf' });

		const upload = await readUpload(formWith(file), 'file', opts);

		expect(upload.filename).toBe('avv.pdf');
		expect(upload.contentType).toBe('application/pdf');
		expect(upload.bytes.byteLength).toBe(10);
	});

	it('rejects a file over the limit', async () => {
		const file = new File([new Uint8Array(2048)], 'big.pdf', { type: 'application/pdf' });

		await expect(readUpload(formWith(file), 'file', opts)).rejects.toThrow(/too large/i);
	});

	it('rejects a disallowed content type', async () => {
		const file = new File([new Uint8Array(10)], 'x.html', { type: 'text/html' });

		await expect(readUpload(formWith(file), 'file', opts)).rejects.toThrow(/type/i);
	});

	it('rejects an empty field', async () => {
		await expect(readUpload(new FormData(), 'file', opts)).rejects.toThrow(/no file/i);
	});

	it('strips any path from the reported filename', async () => {
		const file = new File([new Uint8Array(4)], '../../etc/passwd.pdf', {
			type: 'application/pdf'
		});

		expect((await readUpload(formWith(file), 'file', opts)).filename).toBe('passwd.pdf');
	});
});

const MB = 1024 * 1024;
const limits = { maxPages: 10, maxInflatedBytes: MB, pdfjs: 'draws' as const };

describe('checkPdfUpload', () => {
	it('accepts a document within the page limit', async () => {
		expect(await checkPdfUpload(await blankPdf(3), limits)).toEqual({ pages: 3, drawable: true });
	});

	it('rejects a document over the page limit', async () => {
		await expect(checkPdfUpload(await blankPdf(12), limits)).rejects.toMatchObject({
			name: 'Error',
			reason: 'pages',
			message: 'PDF has too many pages: 12, limit 10.'
		});
	});

	it('rejects bytes it cannot parse as a PDF', async () => {
		await expect(checkPdfUpload(new Uint8Array([1, 2, 3]), limits)).rejects.toMatchObject({
			reason: 'unreadable',
			message: 'This file could not be read as a PDF.'
		});
	});

	it('rejects a document that unpacks past the bound while it is loaded', async () => {
		await expect(checkPdfUpload(await objectStreamPdf(8), limits)).rejects.toMatchObject({
			reason: 'unreadable',
			message: 'This PDF cannot be accepted: too large once unpacked.'
		});
	});

	it('refuses what pdfjs would unpack past the bound only where pdfjs has to parse it', async () => {
		const bytes = pdfUnpackingTo(2 * MB);
		expect(await checkPdfUpload(bytes, limits)).toEqual({ pages: 1, drawable: false });
		await expect(checkPdfUpload(bytes, { ...limits, pdfjs: 'parses' })).rejects.toMatchObject({
			reason: 'unreadable',
			message: 'This PDF cannot be accepted: too large once unpacked.'
		});
		const wider = { ...limits, maxInflatedBytes: 4 * MB };
		expect(await checkPdfUpload(bytes, wider)).toEqual({ pages: 1, drawable: true });
	});

	it('counts what an image unpacks to where it is drawn, whatever size it declares', async () => {
		const bytes = onePage(
			'/XObject << /Im0 5 0 R >>',
			stream('', Buffer.from('q 595 0 0 842 0 0 cm /Im0 Do Q')),
			stream(
				'/Type /XObject /Subtype /Image /Width 8 /Height 8 /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode',
				deflateSync(Buffer.alloc(2 * MB))
			)
		);
		expect((await checkPdfUpload(bytes, limits)).drawable).toBe(false);
		expect((await checkPdfUpload(bytes, { ...limits, maxInflatedBytes: 4 * MB })).drawable).toBe(
			true
		);
		expect((await checkPdfUpload(bytes, { ...limits, pdfjs: 'parses' })).pages).toBe(1);
	});

	it('leaves the caller its bytes, and sends no more than them', async () => {
		const pdf = await blankPdf(2);
		const around = new Uint8Array(pdf.length + 2 * MB);
		around.set(pdf, MB);
		const view = Buffer.from(around.buffer, MB, pdf.length);
		const { runPdfJob: run } = await vi.importActual<
			typeof import('../../src/lib/server/pdf/pool')
		>('../../src/lib/server/pdf/pool');
		let sent = 0;
		vi.mocked(runPdfJob).mockImplementationOnce((job, options) => {
			sent = options!.transfer![0]!.byteLength;
			expect(options!.urgent).toBe(true);
			return run(job, options);
		});

		expect((await checkPdfUpload(view, limits)).pages).toBe(2);

		expect(sent).toBe(pdf.length);
		expect(view.equals(pdf)).toBe(true);
	});

	it('does not call a file unreadable when it was the worker that failed', async () => {
		const failed = new PdfWorkerFailed('The PDF worker crashed.');
		vi.mocked(runPdfJob).mockRejectedValueOnce(failed);
		await expect(checkPdfUpload(await blankPdf(1), limits)).rejects.toBe(failed);
	});

	it('leaves the thread that answers requests free while it checks a large file', async () => {
		const bytes = await largePdf();
		await checkPdfUpload(await blankPdf(1), limits);

		const before = process.threadCpuUsage();
		const { pages } = await checkPdfUpload(bytes, {
			maxPages: 1000,
			maxInflatedBytes: 100 * MB,
			pdfjs: 'draws'
		});
		const { user, system } = process.threadCpuUsage(before);

		expect(pages).toBe(1000);
		expect((user + system) / 1000).toBeLessThan(250);
	}, 60_000);
});
