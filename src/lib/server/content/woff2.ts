import { promisify } from 'node:util';
import { brotliCompress, constants } from 'node:zlib';
import { MAX_FONT_BYTES } from '../../font-faces';
import { KNOWN_TAGS, readFontMetadata, sfntParts, type FontMetadata } from './font-metadata';
import { sniffFontType } from './theme';

const compress = promisify(brotliCompress);

/** The best quality saves some 6 % more and takes fifty times as long, while a request waits. */
const QUALITY = 9;

export type ServedFace = FontMetadata & { bytes: Uint8Array };

export async function servedFace(
	bytes: Uint8Array
): Promise<ServedFace | 'unreadable' | 'too-large'> {
	const metadata = readFontMetadata(bytes);
	if (!metadata) return 'unreadable';
	let woff2 = await toWoff2(bytes);
	if (woff2 && woff2.length > MAX_FONT_BYTES) {
		woff2 = await toWoff2(bytes, constants.BROTLI_MAX_QUALITY);
	}
	if (!woff2) return 'unreadable';
	if (woff2.length > MAX_FONT_BYTES) return 'too-large';
	return { ...metadata, contentType: 'font/woff2', bytes: woff2 };
}

export async function toWoff2(bytes: Uint8Array, quality = QUALITY): Promise<Uint8Array | null> {
	if (sniffFontType(bytes) === 'font/woff2') return bytes;
	const parts = sfntParts(bytes);
	if (!parts || parts.tables.size === 0) return null;

	const entries = [...parts.tables];
	const directory: number[] = [];
	for (const [tag, table] of entries) {
		const known = KNOWN_TAGS.indexOf(tag);
		const version = tag === 'glyf' || tag === 'loca' ? 3 : 0;
		directory.push((version << 6) | (known === -1 ? 63 : known));
		if (known === -1) directory.push(...[...tag].map((char) => char.charCodeAt(0)));
		directory.push(...base128(table.length));
	}

	const stream = new Uint8Array(entries.reduce((sum, [, table]) => sum + table.length, 0));
	let at = 0;
	for (const [, table] of entries) {
		stream.set(table, at);
		at += table.length;
	}
	const compressed = new Uint8Array(
		await compress(stream, {
			params: {
				[constants.BROTLI_PARAM_MODE]: constants.BROTLI_MODE_FONT,
				[constants.BROTLI_PARAM_QUALITY]: quality,
				[constants.BROTLI_PARAM_SIZE_HINT]: stream.length
			}
		})
	);

	const sfntSize = entries.reduce(
		(sum, [, table]) => sum + Math.ceil(table.length / 4) * 4,
		12 + 16 * entries.length
	);
	const headerSize = 48 + directory.length;
	const length = Math.ceil((headerSize + compressed.length) / 4) * 4;

	const file = new Uint8Array(length);
	const header = new DataView(file.buffer);
	header.setUint32(0, 0x774f4632); // wOF2
	header.setUint32(4, parts.flavor);
	header.setUint32(8, length);
	header.setUint16(12, entries.length);
	header.setUint32(16, sfntSize);
	header.setUint32(20, compressed.length);
	header.setUint16(24, 1); // the file's own version, which nothing reads
	file.set(directory, 48);
	file.set(compressed, headerSize);
	return file;
}

function base128(value: number): number[] {
	const bytes = [value & 0x7f];
	for (let rest = Math.floor(value / 128); rest > 0; rest = Math.floor(rest / 128)) {
		bytes.unshift((rest & 0x7f) | 0x80);
	}
	return bytes;
}
