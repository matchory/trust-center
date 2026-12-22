import { brotliDecompressSync, inflateSync } from 'node:zlib';
import { sniffFontType } from './theme';

/**
 * What a font file says about itself: the weight, or the weight range of a
 * variable font, and whether it is the italic. The branding page maps an
 * upload by these, so nobody assigns a file to a weight by hand.
 *
 * Read here from the three places they live rather than through a font
 * library. They are few and simple: `OS/2`'s `usWeightClass` and
 * `fsSelection`, and `fvar`'s `wght` axis. The one parser already in the tree,
 * `@pdf-lib/fontkit`, is a fork last released in 2021, and `fontkit` and
 * `opentype.js` would add hundreds of kilobytes (and, for WOFF2, a JavaScript
 * Brotli) to read four numbers from a file an operator uploads. Node's own
 * zlib inflates WOFF and decompresses WOFF2, with a ceiling on the output.
 */
export interface FontMetadata {
	contentType: 'font/woff2' | 'font/woff' | 'font/ttf' | 'font/otf';
	/** Equal ends for a static face. */
	weight: { min: number; max: number };
	style: 'normal' | 'italic';
}

/** Past this, a font's tables are refused, compressed or not: a bound on what an upload can grow to. */
const MAX_TABLES_BYTES = 32 * 1024 * 1024;

const ITALIC = 1 << 0;
const OBLIQUE = 1 << 9;

type Tables = Map<string, Uint8Array>;

/** Null for anything that is not a font whose weight can be read, never a throw. */
export function readFontMetadata(bytes: Uint8Array): FontMetadata | null {
	const contentType = sniffFontType(bytes);
	if (!contentType) return null;

	let tables: Tables | null;
	try {
		tables =
			contentType === 'font/woff2'
				? woff2Tables(bytes)
				: contentType === 'font/woff'
					? woffTables(bytes)
					: sfntTables(bytes);
	} catch {
		// A RangeError from a read past the end, or zlib's refusal of a stream.
		return null;
	}
	if (!tables) return null;

	const os2 = tables.get('OS/2');
	if (!os2 || os2.length < 64) return null;
	const os2View = view(os2);
	const weightClass = os2View.getUint16(4);
	const fsSelection = os2View.getUint16(62);
	if (!isCssWeight(weightClass)) return null;

	const range = wghtAxis(tables.get('fvar'));
	if (range === null) return null;

	return {
		contentType,
		weight: range ?? { min: weightClass, max: weightClass },
		style: fsSelection & (ITALIC | OBLIQUE) ? 'italic' : 'normal'
	};
}

/** CSS names weights 1 to 1000; a font outside that cannot be declared. */
const isCssWeight = (weight: number) => Number.isInteger(weight) && weight >= 1 && weight <= 1000;

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

const tagAt = (data: DataView, offset: number) =>
	String.fromCharCode(
		data.getUint8(offset),
		data.getUint8(offset + 1),
		data.getUint8(offset + 2),
		data.getUint8(offset + 3)
	);

/**
 * The `wght` axis as a weight range; undefined when the font has no such axis
 * (a static face, or a variable one along other axes only), and null when it
 * has one CSS cannot use.
 */
function wghtAxis(fvar: Uint8Array | undefined): { min: number; max: number } | null | undefined {
	if (!fvar) return undefined;
	const data = view(fvar);
	const axesOffset = data.getUint16(4);
	const axisCount = data.getUint16(8);
	const axisSize = data.getUint16(10);
	for (let index = 0; index < axisCount; index++) {
		const at = axesOffset + index * axisSize;
		if (tagAt(data, at) !== 'wght') continue;
		// 16.16 fixed point; a weight is a whole number in CSS.
		const min = Math.round(data.getInt32(at + 4) / 65536);
		const max = Math.round(data.getInt32(at + 12) / 65536);
		return isCssWeight(min) && isCssWeight(max) && min <= max ? { min, max } : null;
	}
	return undefined;
}

const WANTED = new Set(['OS/2', 'fvar']);

/**
 * Every table of a TrueType, CFF or WOFF 1.0 font, in directory order, with
 * the sfnt version (`0x00010000` or `OTTO`): what `toWoff2` re-wraps. Null
 * for anything else, or a file that does not parse.
 */
export function sfntParts(bytes: Uint8Array): { flavor: number; tables: Tables } | null {
	const type = sniffFontType(bytes);
	try {
		if (type === 'font/ttf' || type === 'font/otf') {
			return { flavor: view(bytes).getUint32(0), tables: sfntTables(bytes, null) };
		}
		if (type === 'font/woff') {
			return { flavor: view(bytes).getUint32(4), tables: woffTables(bytes, null) };
		}
	} catch {
		// A read past the end, or zlib's refusal of a stream.
	}
	return null;
}

/** TrueType and CFF alike: a table directory of tag, checksum, offset, length. */
function sfntTables(bytes: Uint8Array, wanted: Set<string> | null = WANTED): Tables {
	const data = view(bytes);
	const count = data.getUint16(4);
	const tables: Tables = new Map();
	let total = 0;
	for (let index = 0; index < count; index++) {
		const record = 12 + 16 * index;
		const tag = tagAt(data, record);
		if (wanted && !wanted.has(tag)) continue;
		// Records may overlap, so the file's own size bounds nothing: thousands
		// of them over the same bytes add up to a font of any size.
		total += data.getUint32(record + 12);
		if (total > MAX_TABLES_BYTES) throw new RangeError('tables too large');
		tables.set(tag, slice(bytes, data.getUint32(record + 8), data.getUint32(record + 12)));
	}
	return tables;
}

/** A table's bytes, refusing one that claims to run past the end of the file. */
function slice(bytes: Uint8Array, offset: number, length: number): Uint8Array {
	if (offset + length > bytes.length) throw new RangeError('table runs past the end of the file');
	return bytes.subarray(offset, offset + length);
}

/** WOFF 1.0: the sfnt's tables, each zlib-compressed unless that would not have saved anything. */
function woffTables(bytes: Uint8Array, wanted: Set<string> | null = WANTED): Tables {
	const data = view(bytes);
	const count = data.getUint16(12);
	const tables: Tables = new Map();
	let total = 0;
	for (let index = 0; index < count; index++) {
		const record = 44 + 20 * index;
		const tag = tagAt(data, record);
		if (wanted && !wanted.has(tag)) continue;
		const stored = slice(bytes, data.getUint32(record + 4), data.getUint32(record + 8));
		const length = data.getUint32(record + 12);
		total += length;
		if (total > MAX_TABLES_BYTES) throw new RangeError('tables too large');
		tables.set(
			tag,
			stored.length < length
				? new Uint8Array(inflateSync(stored, { maxOutputLength: length }))
				: stored
		);
	}
	return tables;
}

/* WOFF2's known-table tags, by the index its directory uses for them (W3C WOFF2 §5.1). */
export const KNOWN_TAGS = [
	'cmap',
	'head',
	'hhea',
	'hmtx',
	'maxp',
	'name',
	'OS/2',
	'post',
	'cvt ',
	'fpgm',
	'glyf',
	'loca',
	'prep',
	'CFF ',
	'VORG',
	'EBDT',
	'EBLC',
	'gasp',
	'hdmx',
	'kern',
	'LTSH',
	'PCLT',
	'VDMX',
	'vhea',
	'vmtx',
	'BASE',
	'GDEF',
	'GPOS',
	'GSUB',
	'EBSC',
	'JSTF',
	'MATH',
	'CBDT',
	'CBLC',
	'COLR',
	'CPAL',
	'SVG ',
	'sbix',
	'acnt',
	'avar',
	'bdat',
	'bloc',
	'bsln',
	'cvar',
	'fdsc',
	'feat',
	'fmtx',
	'fvar',
	'gvar',
	'hsty',
	'just',
	'lcar',
	'mort',
	'morx',
	'opbd',
	'prop',
	'trak',
	'Zapf',
	'Silf',
	'Glat',
	'Gloc',
	'Feat',
	'Sill'
];

/**
 * WOFF2: a directory of variable-length records, then every table in one
 * Brotli stream, back to back in directory order. `OS/2` and `fvar` are never
 * transformed, so they are read as they are; only `glyf`, `loca` and `hmtx`
 * can be, and their transformed lengths are what place the tables after them.
 */
export function woff2Tables(bytes: Uint8Array, wanted: Set<string> | null = WANTED): Tables | null {
	const data = view(bytes);
	// A collection holds several fonts, and so several weights: not one face.
	if (tagAt(data, 4) === 'ttcf') return null;
	const count = data.getUint16(12);
	const compressedLength = data.getUint32(20);

	let at = 48;
	const base128 = () => {
		let value = 0;
		for (let i = 0; i < 5; i++) {
			const byte = data.getUint8(at++);
			value = value * 128 + (byte & 0x7f);
			if (!(byte & 0x80)) return value;
		}
		throw new RangeError('UIntBase128 longer than five bytes');
	};

	const entries: { tag: string; length: number }[] = [];
	for (let index = 0; index < count; index++) {
		const flags = data.getUint8(at++);
		const known = flags & 0x3f;
		let tag: string;
		if (known === 63) {
			tag = tagAt(data, at);
			at += 4;
		} else {
			tag = KNOWN_TAGS[known]!;
		}
		const version = flags >> 6;
		const origLength = base128();
		// glyf and loca are transformed at version 0 and plain at 3; every other
		// table the other way round.
		const transformed = tag === 'glyf' || tag === 'loca' ? version !== 3 : version !== 0;
		entries.push({ tag, length: transformed ? base128() : origLength });
	}

	const total = entries.reduce((sum, entry) => sum + entry.length, 0);
	if (total > MAX_TABLES_BYTES) return null;
	const stream = new Uint8Array(
		brotliDecompressSync(slice(bytes, at, compressedLength), { maxOutputLength: total })
	);

	const tables: Tables = new Map();
	let offset = 0;
	for (const entry of entries) {
		if (!wanted || wanted.has(entry.tag)) {
			tables.set(entry.tag, slice(stream, offset, entry.length));
		}
		offset += entry.length;
	}
	return tables;
}
