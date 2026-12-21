import { readFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { readFontMetadata } from '../../src/lib/server/content/font-metadata';

/* Real fonts, subset to "Aa" (tests/fixtures/theme/README.md): one of each
   container the portal accepts, a variable face and an italic one. */
const fixture = async (name: string) =>
	new Uint8Array(await readFile(new URL(`../fixtures/theme/${name}`, import.meta.url)));

/**
 * An sfnt holding only the tables given, which is all the reader looks at: the
 * cases a real font would not show (no OS/2, a weight out of range, a `wght`
 * axis that runs backwards) without shipping a broken font as a fixture.
 */
function sfnt(tables: Record<string, Uint8Array>, version = 0x00010000): Uint8Array {
	const tags = Object.keys(tables).sort();
	const header = 12 + 16 * tags.length;
	const size = tags.reduce((total, tag) => total + Math.ceil(tables[tag]!.length / 4) * 4, header);
	const bytes = new Uint8Array(size);
	const view = new DataView(bytes.buffer);
	view.setUint32(0, version);
	view.setUint16(4, tags.length);
	let offset = header;
	tags.forEach((tag, index) => {
		const record = 12 + 16 * index;
		for (let i = 0; i < 4; i++) view.setUint8(record + i, tag.charCodeAt(i));
		view.setUint32(record + 8, offset);
		view.setUint32(record + 12, tables[tag]!.length);
		bytes.set(tables[tag]!, offset);
		offset += Math.ceil(tables[tag]!.length / 4) * 4;
	});
	return bytes;
}

function os2(weight: number, fsSelection = 0x40): Uint8Array {
	const table = new Uint8Array(78);
	const view = new DataView(table.buffer);
	view.setUint16(4, weight);
	view.setUint16(62, fsSelection);
	return table;
}

function fvar(axes: [string, number, number, number][]): Uint8Array {
	const table = new Uint8Array(16 + 20 * axes.length);
	const view = new DataView(table.buffer);
	view.setUint16(0, 1);
	view.setUint16(4, 16);
	view.setUint16(8, axes.length);
	view.setUint16(10, 20);
	axes.forEach(([tag, min, def, max], index) => {
		const at = 16 + 20 * index;
		for (let i = 0; i < 4; i++) view.setUint8(at + i, tag.charCodeAt(i));
		view.setInt32(at + 4, min * 65536);
		view.setInt32(at + 8, def * 65536);
		view.setInt32(at + 12, max * 65536);
	});
	return table;
}

/** The same tables in a WOFF 1.0 wrapper, each compressed. */
function woff(tables: Record<string, Uint8Array>): Uint8Array {
	const tags = Object.keys(tables).sort();
	const compressed = tags.map((tag) => new Uint8Array(deflateSync(tables[tag]!)));
	const header = 44 + 20 * tags.length;
	const size = compressed.reduce((total, data) => total + Math.ceil(data.length / 4) * 4, header);
	const bytes = new Uint8Array(size);
	const view = new DataView(bytes.buffer);
	view.setUint32(0, 0x774f4646);
	view.setUint32(4, 0x00010000);
	view.setUint32(8, size);
	view.setUint16(12, tags.length);
	let offset = header;
	tags.forEach((tag, index) => {
		const record = 44 + 20 * index;
		for (let i = 0; i < 4; i++) view.setUint8(record + i, tag.charCodeAt(i));
		view.setUint32(record + 4, offset);
		view.setUint32(record + 8, compressed[index]!.length);
		view.setUint32(record + 12, tables[tag]!.length);
		bytes.set(compressed[index]!, offset);
		offset += Math.ceil(compressed[index]!.length / 4) * 4;
	});
	return bytes;
}

describe('readFontMetadata', () => {
	it('reads the weight from OS/2 in each container', async () => {
		expect(readFontMetadata(await fixture('fixture-serif-400.ttf'))).toEqual({
			contentType: 'font/ttf',
			weight: { min: 400, max: 400 },
			style: 'normal'
		});
		expect(readFontMetadata(await fixture('fixture-serif-700.woff'))).toEqual({
			contentType: 'font/woff',
			weight: { min: 700, max: 700 },
			style: 'normal'
		});
		expect(readFontMetadata(await fixture('fixture-serif-400.woff2'))).toEqual({
			contentType: 'font/woff2',
			weight: { min: 400, max: 400 },
			style: 'normal'
		});
		expect(readFontMetadata(await fixture('fixture-serif-700.woff2'))).toMatchObject({
			weight: { min: 700, max: 700 }
		});
	});

	it('reads a variable font’s weight range from its wght axis, not its default weight', async () => {
		expect(readFontMetadata(await fixture('fixture-sans-variable-normal.woff2'))).toEqual({
			contentType: 'font/woff2',
			weight: { min: 200, max: 800 },
			style: 'normal'
		});
	});

	it('reads italic from the fsSelection italic bit', async () => {
		expect(readFontMetadata(await fixture('fixture-sans-variable-italic.woff2'))).toEqual({
			contentType: 'font/woff2',
			weight: { min: 200, max: 800 },
			style: 'italic'
		});
		// Bit 9, oblique, is drawn in the italic slot too.
		expect(readFontMetadata(sfnt({ 'OS/2': os2(400, 0x200) }))?.style).toBe('italic');
	});

	it('reads a CFF font and a WOFF of either', () => {
		const tables = { 'OS/2': os2(600), fvar: fvar([['wdth', 75, 100, 100]]) };
		// A width axis alone is no weight range: the face is its OS/2 weight.
		expect(readFontMetadata(sfnt(tables, 0x4f54544f))).toEqual({
			contentType: 'font/otf',
			weight: { min: 600, max: 600 },
			style: 'normal'
		});
		expect(readFontMetadata(woff({ 'OS/2': os2(300) }))?.weight).toEqual({ min: 300, max: 300 });
	});

	it('refuses a file whose weight cannot be read', () => {
		// No OS/2 at all.
		expect(readFontMetadata(sfnt({ head: new Uint8Array(54) }))).toBeNull();
		// A weight outside 1 to 1000, which CSS cannot name.
		expect(readFontMetadata(sfnt({ 'OS/2': os2(0) }))).toBeNull();
		expect(readFontMetadata(sfnt({ 'OS/2': os2(1001) }))).toBeNull();
		// An axis that runs backwards, or past what CSS can name.
		expect(
			readFontMetadata(sfnt({ 'OS/2': os2(400), fvar: fvar([['wght', 900, 400, 100]]) }))
		).toBeNull();
		expect(
			readFontMetadata(sfnt({ 'OS/2': os2(400), fvar: fvar([['wght', 100, 400, 1200]]) }))
		).toBeNull();
		// A table that claims to run past the end of the file.
		const truncated = sfnt({ 'OS/2': os2(400) }).subarray(0, 40);
		expect(readFontMetadata(truncated)).toBeNull();
	});

	it('refuses what is not a font, and a collection', () => {
		expect(readFontMetadata(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
		expect(readFontMetadata(new Uint8Array([0x77, 0x4f, 0x46, 0x32, 1, 2, 3, 4]))).toBeNull();
		expect(readFontMetadata(new TextEncoder().encode('ttcf\u0000\u0001\u0000\u0000'))).toBeNull();
		expect(readFontMetadata(new Uint8Array([]))).toBeNull();
	});
});
