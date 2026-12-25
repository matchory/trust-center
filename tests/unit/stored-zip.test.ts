import { crc32 } from 'node:zlib';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { storedZip, type StoredEntry } from '../../src/lib/server/delivery/zip';

const AT = new Date('2026-12-03T23:30:42.000Z');

const entry = (name: string, bytes: Uint8Array): StoredEntry => ({
	name,
	size: bytes.byteLength,
	crc32: crc32(bytes),
	open: async () => new Response(bytes as Uint8Array<ArrayBuffer>).body!
});

async function written(entries: StoredEntry[]) {
	const zip = storedZip(entries, AT);
	const chunks: Uint8Array[] = [];
	for await (const chunk of zip.chunks()) chunks.push(chunk);
	return { size: zip.size, bytes: Buffer.concat(chunks) };
}

describe('storedZip', () => {
	it('writes an archive a reader opens with its checksums checked, of the size it announced', async () => {
		const large = Uint8Array.from({ length: 300_000 }, (_, index) => index % 251);
		const { size, bytes } = await written([
			entry('Prüfbericht.pdf', large),
			entry('leer.pdf', new Uint8Array(0)),
			entry('信頼.pdf', Uint8Array.of(1, 2, 3))
		]);

		expect(bytes.byteLength).toBe(size);
		const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
		expect(Object.keys(zip.files)).toEqual(['Prüfbericht.pdf', 'leer.pdf', '信頼.pdf']);
		expect(await zip.file('Prüfbericht.pdf')!.async('uint8array')).toEqual(large);
		expect(zip.file('信頼.pdf')!.date).toEqual(AT);
	});

	it.each([
		['shorter', 2],
		['longer', 4]
	])('fails instead of sending a file that is %s than it was', async (_, length) => {
		const changed: StoredEntry = {
			...entry('policy.pdf', Uint8Array.of(1, 2, 3)),
			open: async () => new Response(new Uint8Array(length)).body!
		};
		await expect(written([changed])).rejects.toThrow('changed');
	});
});
