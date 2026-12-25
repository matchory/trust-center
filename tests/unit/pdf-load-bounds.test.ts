import { deflateRawSync, deflateSync } from 'node:zlib';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it } from 'vitest';
import {
	assertPdfInflationWithinBounds,
	loadPdfWithinBounds,
	PdfInflationRefused
} from '../../src/lib/server/pdf/inflation';

const KB = 1024;
const BOUND = 256 * KB;

function objectStreamPdf(filter: string, encoded: Uint8Array, before = ''): Uint8Array {
	const objects = [
		before,
		'1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
		'2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n'
	].map((text) => Buffer.from(text));
	return new Uint8Array(
		Buffer.concat([
			Buffer.from('%PDF-1.7\n'),
			...objects,
			Buffer.from(
				`5 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Filter ${filter} /Length ${encoded.length} >>\nstream\n`
			),
			encoded,
			Buffer.from('\nendstream\nendobj\ntrailer\n<< /Size 6 /Root 1 0 R >>\n%%EOF\n')
		])
	);
}

const body = (padding: number) =>
	Buffer.concat([
		Buffer.from('3 0 << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] >>'),
		Buffer.alloc(padding, 0x20)
	]);

function runLength(data: Buffer): Uint8Array {
	const out: number[] = [];
	for (let at = 0; at < data.length;) {
		const run = Math.min(128, data.length - at);
		if (data.subarray(at, at + run).every((byte) => byte === data[at])) {
			out.push(257 - run, data[at]!);
		} else {
			out.push(run - 1, ...data.subarray(at, at + run));
		}
		at += run;
	}
	return new Uint8Array([...out, 128]);
}

/** LZW as pdf-lib reads it: literal codes only, cleared before the codes widen past nine bits. */
function lzw(data: Buffer): Uint8Array {
	const codes = [256];
	for (const [index, byte] of data.entries()) {
		if (index > 0 && index % 250 === 0) codes.push(256);
		codes.push(byte);
	}
	codes.push(257);
	const out: number[] = [];
	let bits = 0;
	let held = 0;
	for (const code of codes) {
		held = (held << 9) | code;
		bits += 9;
		while (bits >= 8) {
			out.push((held >> (bits - 8)) & 0xff);
			bits -= 8;
		}
		held &= (1 << bits) - 1;
	}
	if (bits > 0) out.push((held << (8 - bits)) & 0xff);
	return new Uint8Array(out);
}

const hex = (data: Uint8Array) =>
	new Uint8Array(Buffer.from(`${Buffer.from(data).toString('hex')}>`));

/** A Flate stream whose matches reach back into a preset dictionary zlib was never given. */
const pastItsStart = (data: Buffer) =>
	new Uint8Array(
		Buffer.concat([
			Buffer.from([0x78, 0x9c]),
			deflateRawSync(data, { dictionary: Buffer.alloc(32 * KB, 0x20) })
		])
	);

const loads = async (pdf: Uint8Array) =>
	expect((await loadPdfWithinBounds(pdf, BOUND)).getPage(0).getWidth()).toBe(595);
const refused = (pdf: Uint8Array) =>
	expect(loadPdfWithinBounds(pdf, BOUND)).rejects.toBeInstanceOf(PdfInflationRefused);

describe('loadPdfWithinBounds', () => {
	it.each([
		['RunLength', '/RunLengthDecode', runLength],
		['LZW', '/LZWDecode', lzw],
		[
			'ASCIIHex over Flate',
			'[/ASCIIHexDecode /FlateDecode]',
			(data: Buffer) => hex(deflateSync(data))
		]
	])('counts %s as pdf-lib decodes it', async (_, filter, encode) => {
		await loads(objectStreamPdf(filter, encode(body(KB))));
		await refused(objectStreamPdf(filter, encode(body(2 * BOUND))));
	});

	it('resolves an indirect filter as pdf-lib does', async () => {
		const before = '9 0 obj\n/FlateDecode\nendobj\n';
		await loads(objectStreamPdf('9 0 R', deflateSync(body(KB)), before));
		await refused(objectStreamPdf('9 0 R', deflateSync(body(2 * BOUND)), before));
	});

	it('counts many small streams by what they unpack to', async () => {
		const pdf = await PDFDocument.create();
		pdf.addPage([595, 842]);
		for (let index = 0; index < 1000; index++)
			pdf.context.register(pdf.context.obj({ Index: index }));
		await loads(await pdf.save());
	});

	it('counts a Flate stream zlib rejects as far as pdf-lib reads it', async () => {
		const small = objectStreamPdf('/FlateDecode', pastItsStart(body(KB)));
		await expect(assertPdfInflationWithinBounds(small, BOUND)).rejects.toBeInstanceOf(
			PdfInflationRefused
		);
		await loads(small);
		await refused(objectStreamPdf('/FlateDecode', pastItsStart(body(2 * BOUND))));
	});
});
