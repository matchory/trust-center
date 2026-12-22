import { brotliDecompressSync, inflateSync } from 'node:zlib';
import { sniffFontType } from './theme';

export interface FontMetadata {
	contentType: 'font/woff2' | 'font/woff' | 'font/ttf' | 'font/otf';
	weight: { min: number; max: number };
	style: 'normal' | 'italic';
}

/** Bounds what a compressed upload can inflate to. */
const MAX_TABLES_BYTES = 32 * 1024 * 1024;

const ITALIC = 1 << 0;
const OBLIQUE = 1 << 9;

type Tables = Map<string, Uint8Array>;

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

const isCssWeight = (weight: number) => Number.isInteger(weight) && weight >= 1 && weight <= 1000;

const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

const tagAt = (data: DataView, offset: number) =>
	String.fromCharCode(
		data.getUint8(offset),
		data.getUint8(offset + 1),
		data.getUint8(offset + 2),
		data.getUint8(offset + 3)
	);

/** Undefined without a `wght` axis, null when CSS cannot use its range. */
function wghtAxis(fvar: Uint8Array | undefined): { min: number; max: number } | null | undefined {
	if (!fvar) return undefined;
	const data = view(fvar);
	const axesOffset = data.getUint16(4);
	const axisCount = data.getUint16(8);
	const axisSize = data.getUint16(10);
	for (let index = 0; index < axisCount; index++) {
		const at = axesOffset + index * axisSize;
		if (tagAt(data, at) !== 'wght') continue;
		// 16.16 fixed point.
		const min = Math.round(data.getInt32(at + 4) / 65536);
		const max = Math.round(data.getInt32(at + 12) / 65536);
		return isCssWeight(min) && isCssWeight(max) && min <= max ? { min, max } : null;
	}
	return undefined;
}

const WANTED = new Set(['OS/2', 'fvar']);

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

function sfntTables(bytes: Uint8Array, wanted: Set<string> | null = WANTED): Tables {
	const data = view(bytes);
	const count = data.getUint16(4);
	const tables: Tables = new Map();
	let total = 0;
	for (let index = 0; index < count; index++) {
		const record = 12 + 16 * index;
		const tag = tagAt(data, record);
		if (wanted && !wanted.has(tag)) continue;
		// Records may overlap, so the file's own size does not bound their sum.
		total += data.getUint32(record + 12);
		if (total > MAX_TABLES_BYTES) throw new RangeError('tables too large');
		tables.set(tag, slice(bytes, data.getUint32(record + 8), data.getUint32(record + 12)));
	}
	return tables;
}

function slice(bytes: Uint8Array, offset: number, length: number): Uint8Array {
	if (offset + length > bytes.length) throw new RangeError('table runs past the end of the file');
	return bytes.subarray(offset, offset + length);
}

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

/* In the order of W3C WOFF2 §5.1: a directory names a tag by its index here. */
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

/** Only `glyf`, `loca` and `hmtx` can be transformed, so `OS/2` and `fvar` read as they are. */
export function woff2Tables(bytes: Uint8Array, wanted: Set<string> | null = WANTED): Tables | null {
	const data = view(bytes);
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
		// The null transform is version 3 for glyf and loca, 0 for every other table.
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
