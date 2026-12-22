import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { MAX_FONT_BYTES } from '../../src/lib/font-faces';
import {
	readFontMetadata,
	sfntParts,
	woff2Tables
} from '../../src/lib/server/content/font-metadata';
import { servedFace, toWoff2 } from '../../src/lib/server/content/woff2';

const fixture = async (name: string) =>
	new Uint8Array(await readFile(new URL(`../fixtures/theme/${name}`, import.meta.url)));

describe('toWoff2', () => {
	it('re-wraps a TrueType font as a WOFF2 the reader reads back to the same weight', async () => {
		const ttf = await fixture('fixture-serif-400.ttf');
		const woff2 = (await toWoff2(ttf))!;

		expect(new TextDecoder().decode(woff2.subarray(0, 4))).toBe('wOF2');
		// Offset 8 holds the file's length, padded to four bytes.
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

/** The font with one more table: noise that no quality shrinks, then text the best one shrinks more. */
async function padded(noise: number, words: number): Promise<Uint8Array> {
	const source = await fixture('fixture-serif-400.ttf');
	const { flavor, tables } = sfntParts(source)!;
	let seed = 1;
	const random = () => (seed = (seed * 48271) % 2147483647);
	const extra = new Uint8Array(noise + words * 4);
	for (let at = 0; at < noise; at++) extra[at] = random() >> 8;
	for (let at = 0; at < words; at++) {
		const word = (random() >> 8) % 2048;
		extra.set([word >> 8, word & 0xff, (word * 7) & 0xff, (word * 13) & 0xff], noise + at * 4);
	}
	const all = [...tables, ['zzzz', extra] as const];
	const header = 12 + 16 * all.length;
	const file = new Uint8Array(all.reduce((sum, [, table]) => sum + table.length + 3, header));
	const data = new DataView(file.buffer);
	data.setUint32(0, flavor);
	data.setUint16(4, all.length);
	let at = header;
	for (const [index, [tag, table]] of all.entries()) {
		const record = 12 + 16 * index;
		for (let char = 0; char < 4; char++) file[record + char] = tag.charCodeAt(char);
		data.setUint32(record + 8, at);
		data.setUint32(record + 12, table.length);
		file.set(table, at);
		at += Math.ceil(table.length / 4) * 4;
	}
	return file;
}

describe('servedFace', () => {
	it('compresses once more, at the best quality, a file that would only then fit', async () => {
		const file = await padded(900_000, 60_000);
		expect((await toWoff2(file))!.length).toBeGreaterThan(MAX_FONT_BYTES);

		const face = await servedFace(file);
		expect(face).toMatchObject({ weight: { min: 400, max: 400 }, contentType: 'font/woff2' });
		expect((face as { bytes: Uint8Array }).bytes.length).toBeLessThanOrEqual(MAX_FONT_BYTES);
	});

	it('refuses a file too large at any quality', async () => {
		expect(await servedFace(await padded(MAX_FONT_BYTES, 0))).toBe('too-large');
	});
});
