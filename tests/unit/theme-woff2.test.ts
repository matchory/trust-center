import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import {
	readFontMetadata,
	sfntParts,
	woff2Tables
} from '../../src/lib/server/content/font-metadata';
import { toWoff2 } from '../../src/lib/server/content/woff2';

const fixture = async (name: string) =>
	new Uint8Array(await readFile(new URL(`../fixtures/theme/${name}`, import.meta.url)));

describe('toWoff2', () => {
	it('re-wraps a TrueType font as a WOFF2 the reader reads back to the same weight', async () => {
		const ttf = await fixture('fixture-serif-400.ttf');
		const woff2 = (await toWoff2(ttf))!;

		expect(new TextDecoder().decode(woff2.subarray(0, 4))).toBe('wOF2');
		// The header's length is the file's, padded to four bytes.
		expect(new DataView(woff2.buffer).getUint32(8)).toBe(woff2.length);
		expect(woff2.length % 4).toBe(0);
		expect(woff2.length).toBeLessThan(ttf.length);
		expect(readFontMetadata(woff2)).toEqual({
			contentType: 'font/woff2',
			weight: { min: 400, max: 400 },
			style: 'normal'
		});
	});

	it('keeps every table byte for byte, and a WOFF 1.0 file too', async () => {
		for (const name of ['fixture-serif-400.ttf', 'fixture-serif-700.woff']) {
			const source = await fixture(name);
			const woff2 = (await toWoff2(source))!;
			const tables = woff2Tables(woff2, null)!;
			const original = sfntParts(source)!.tables;
			expect([...tables.keys()]).toEqual([...original.keys()]);
			for (const [tag, table] of original) expect(tables.get(tag)).toEqual(table);
		}
	});

	// Table records may all point at the same bytes, so a small file can ask
	// for a buffer of any size.
	it('refuses a small file whose tables add up to a huge font', async () => {
		const tables = 2000;
		const body = 65_536;
		const start = 12 + 16 * tables;
		const file = new Uint8Array(start + body);
		const data = new DataView(file.buffer);
		data.setUint32(0, 0x00010000);
		data.setUint16(4, tables);
		for (let index = 0; index < tables; index++) {
			const record = 12 + 16 * index;
			data.setUint32(record, 0x41410000 + index);
			data.setUint32(record + 8, start);
			data.setUint32(record + 12, body);
		}
		expect(await toWoff2(file)).toBeNull();
	});

	it('returns a WOFF2 as it is, and refuses what is not a font', async () => {
		const woff2 = await fixture('fixture-serif-400.woff2');
		expect(await toWoff2(woff2)).toBe(woff2);
		expect(await toWoff2(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
		expect(await toWoff2(new Uint8Array([0, 1, 0, 0, 0, 0]))).toBeNull();
	});
});
