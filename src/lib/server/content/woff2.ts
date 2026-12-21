import { promisify } from 'node:util';
import { brotliCompress, constants } from 'node:zlib';
import { KNOWN_TAGS, sfntParts } from './font-metadata';
import { sniffFontType } from './theme';

const compress = promisify(brotliCompress);

/**
 * A font as WOFF2, the one format every face is served in: about a third of a
 * TrueType file, and what every browser the portal supports reads.
 *
 * Written with null transforms (W3C WOFF2 §5): every table as it is, `glyf`
 * and `loca` marked transform version 3, and the lot Brotli-compressed as one
 * stream. The glyph transform would save a little more, and is the one part
 * of the format that is work to write; the compression is most of the gain.
 *
 * A WOFF2 comes back as it is. Null for anything that is not a font this can
 * read. Async, because compressing a font at quality 11 takes long enough to
 * matter on the event loop.
 */
export async function toWoff2(bytes: Uint8Array): Promise<Uint8Array | null> {
	if (sniffFontType(bytes) === 'font/woff2') return bytes;
	const parts = sfntParts(bytes);
	if (!parts || parts.tables.size === 0) return null;

	const entries = [...parts.tables];
	const directory: number[] = [];
	for (const [tag, table] of entries) {
		const known = KNOWN_TAGS.indexOf(tag);
		// glyf and loca are transformed at version 0 and plain at 3; every other
		// table the other way round, so 0 is its null transform.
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
				[constants.BROTLI_PARAM_QUALITY]: constants.BROTLI_MAX_QUALITY,
				[constants.BROTLI_PARAM_SIZE_HINT]: stream.length
			}
		})
	);

	// What the sfnt the reader rebuilds will measure: its header, directory and
	// every table padded to four bytes.
	const sfntSize = entries.reduce(
		(sum, [, table]) => sum + Math.ceil(table.length / 4) * 4,
		12 + 16 * entries.length
	);
	const headerSize = 48 + directory.length;
	// The file is padded to four bytes, and its header says so.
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

/** WOFF2's variable-length unsigned integer: seven bits a byte, most significant first. */
function base128(value: number): number[] {
	const bytes = [value & 0x7f];
	for (let rest = Math.floor(value / 128); rest > 0; rest = Math.floor(rest / 128)) {
		bytes.unshift((rest & 0x7f) | 0x80);
	}
	return bytes;
}
