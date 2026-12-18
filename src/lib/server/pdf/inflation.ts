import { constants, createInflateRaw, inflateRawSync } from 'node:zlib';
import {
	decodePDFRawStream,
	ParseSpeeds,
	PDFDocument,
	PDFName,
	PDFParser,
	PDFRawStream,
	type PDFContext,
	type PDFObject
} from 'pdf-lib';

/** A PDF that unpacks past its bound, or is encoded in a way the bound cannot be counted for. */
export class PdfInflationRefused extends Error {}

/**
 * How many times `MAX_UPLOAD_MB` a PDF's compressed streams may inflate to, images aside.
 * pdf-lib and pdfjs inflate them into memory without a limit.
 */
export const PDF_INFLATION_RATIO = 4;

export const pdfInflatedMax = (maxUploadBytes: number) => PDF_INFLATION_RATIO * maxUploadBytes;

/** PDF whitespace, which unlike `\s` includes NUL. */
const WS = '[\\x00\\t\\n\\f\\r ]';
/** Where a name or keyword ends: anything that cannot continue it. */
const END = '(?![^\\x00\\t\\n\\f\\r /<>[\\]()%{}])';
const NAME = '/[^\\x00\\t\\n\\f\\r /<>[\\]()%{}]*';

/** Filters that expand without a zlib stream to count. */
const UNCOUNTED_FILTER = new RegExp(
	`/(?:LZWDecode|LZW|RunLengthDecode|RL|ASCII85Decode|A85|ASCIIHexDecode|AHx)${END}`
);
const FLATE = new RegExp(`/(?:FlateDecode|Fl)${END}`, 'g');
/** `/Filter`, and `/F`, which pdfjs reads as a filter too. */
const FILTER_KEY = new RegExp(`/(Filter|F)${END}`, 'g');
const NAME_AT = new RegExp(NAME, 'y');
const REF_AT = new RegExp(`(\\d+)${WS}+(\\d+)${WS}+R${END}`, 'y');
const SPACE = /[\x00\t\n\f\r ]/;
/** How far a filter's value is read; one that runs on is refused. */
const VALUE_MAX = 4096;

/**
 * The names a filter key's value gives directly, comments skipped as both libraries skip them:
 * `null` when the value is not a name or an array of names, the object's `N G` when it is
 * indirect.
 */
function filterNames(text: string, from: number): string | null | { ref: string } {
	const limit = Math.min(text.length, from + VALUE_MAX);
	let names = '';
	let inArray = false;
	for (let i = from; i < limit;) {
		const char = text[i]!;
		if (SPACE.test(char)) i++;
		else if (char === '%') {
			while (i < limit && text[i] !== '\r' && text[i] !== '\n') i++;
		} else if (char === '/') {
			NAME_AT.lastIndex = i;
			const name = NAME_AT.exec(text)![0];
			names += `${name} `;
			if (!inArray) return names;
			i += name.length;
		} else if (char === '[' && !inArray) {
			inArray = true;
			i++;
		} else if (char === ']' && inArray) return names;
		else {
			REF_AT.lastIndex = i;
			const ref = REF_AT.exec(text);
			return ref ? { ref: `${Number(ref[1])} ${Number(ref[2])}` } : null;
		}
	}
	throw new PdfInflationRefused('a filter this server does not read');
}

const isSpace = (char: string | undefined) => char !== undefined && SPACE.test(char);
const isDigit = (char: string | undefined) => char !== undefined && char >= '0' && char <= '9';

/** Where the `N G obj` that ends at `obj` starts, or -1 when the text there is not one. */
function headerStart(text: string, obj: number): number {
	const after = text[obj + 3];
	if (after !== undefined && !/[\x00\t\n\f\r /<>[\]()%{}]/.test(after)) return -1;
	let i = obj - 1;
	for (const run of [isSpace, isDigit, isSpace, isDigit]) {
		if (!run(text[i])) return -1;
		while (run(text[i])) i--;
	}
	return i + 1;
}

/**
 * Filters must be named directly (an indirect one could resolve to anything) and use Flate at
 * most once per stream, since a second layer would inflate past what is counted. Read from the
 * keys' values, not the whole file, so the bytes of an image cannot spell one by chance.
 */
function assertCountableFilters(text: string): void {
	const assertNames = (names: string) => {
		if (UNCOUNTED_FILTER.test(names)) {
			throw new PdfInflationRefused('an encoding this server does not open');
		}
		if ((names.match(FLATE)?.length ?? 0) > 1) {
			throw new PdfInflationRefused('a stream compressed twice');
		}
	};
	// `/F` is also a file specification or an annotation's flags, so an indirect one is read
	// where it points rather than refused; an indirect `/Filter` is refused.
	const pointedAt = new Set<string>();
	for (const key of text.matchAll(FILTER_KEY)) {
		const names = filterNames(text, key.index + key[0].length);
		if (typeof names === 'string') assertNames(names);
		else if (key[1] === 'Filter')
			throw new PdfInflationRefused('a filter this server does not read');
		else if (names) pointedAt.add(names.ref);
	}
	if (pointedAt.size === 0) return;
	for (let obj = text.indexOf('obj'); obj !== -1; obj = text.indexOf('obj', obj + 1)) {
		const start = headerStart(text, obj);
		if (start === -1) continue;
		const [number, generation] = text
			.slice(start, obj)
			.trim()
			.split(/[\x00\t\n\f\r ]+/);
		if (!pointedAt.has(`${Number(number)} ${Number(generation)}`)) continue;
		const names = filterNames(text, obj + 3);
		if (typeof names === 'string') assertNames(names);
		else if (names) throw new PdfInflationRefused('a filter this server does not read');
	}
}

const IMAGE = new RegExp(`/Subtype${WS}*/Image${END}`);
const TYPE = new RegExp(`/Type${END}`, 'g');
const XOBJECT_TYPE = new RegExp(`/Type${WS}*/XObject${END}`, 'g');
/**
 * Object headers in file order, each with whether a comment begins earlier on its line. Every
 * pointer only moves forward, so a file of digits and keywords is read once.
 */
function objectHeaders(text: string) {
	let obj = text.indexOf('obj');
	const last = { percent: -1, eol: -1 };
	const next = { percent: text.indexOf('%'), cr: text.indexOf('\r'), lf: text.indexOf('\n') };
	let header: { start: number; end: number; commented: boolean } | null = null;
	return (before: number) => {
		for (; obj !== -1 && obj + 3 <= before; obj = text.indexOf('obj', obj + 1)) {
			const start = headerStart(text, obj);
			if (start === -1) continue;
			for (
				;
				next.percent !== -1 && next.percent < start;
				next.percent = text.indexOf('%', next.percent + 1)
			) {
				last.percent = next.percent;
			}
			for (; next.cr !== -1 && next.cr < start; next.cr = text.indexOf('\r', next.cr + 1)) {
				last.eol = Math.max(last.eol, next.cr);
			}
			for (; next.lf !== -1 && next.lf < start; next.lf = text.indexOf('\n', next.lf + 1)) {
				last.eol = Math.max(last.eol, next.lf);
			}
			header = { start, end: obj + 3, commented: last.percent > last.eol };
		}
		return header;
	};
}

/**
 * Whether the stream at `keyword` is beyond doubt an image, which neither library decodes, so a
 * report of screenshots is not refused for its pixels. Its dictionary must open right after an
 * object header outside a comment and close right before the keyword: a header faked inside
 * another object's dictionary leaves that dictionary's `>>` unmatched here.
 */
function isImage(
	text: string,
	keyword: number,
	header: { end: number; commented: boolean } | null,
	previousKeyword: number
): boolean {
	if (!header || header.commented || previousKeyword > header.end) return false;
	if (keyword - header.end > 4096) return false;
	const head = text.slice(header.end, keyword).trim();
	if (/[()%#]|endobj/.test(head) || !head.startsWith('<<') || !head.endsWith('>>')) return false;
	const brackets = head.match(/<<|>>|[<>]/g) ?? [];
	let depth = 0;
	for (const [index, bracket] of brackets.entries()) {
		if (bracket.length === 1) return false;
		depth += bracket === '<<' ? 1 : -1;
		if (depth === 0 && index !== brackets.length - 1) return false;
	}
	if (depth !== 0 || !IMAGE.test(head)) return false;
	return (head.match(TYPE)?.length ?? 0) === (head.match(XOBJECT_TYPE)?.length ?? 0);
}

/** The two bytes both libraries require before a Flate stream's data (CINFO is not checked by either). */
const isZlibHeader = (a: number, b: number) => (a & 0x0f) === 8 && ((a << 8) | b) % 31 === 0;

/** Output held at once by the quick path; a stream that inflates past it is counted as it streams. */
const SYNC_MAX = 4 * 1024 * 1024;

/**
 * What one raw deflate stream inflates to, stopping past `budget`. One that does not decode is
 * refused, not skipped: pdfjs's inflater accepts input zlib rejects.
 */
async function inflatedSize(data: Uint8Array, budget: number): Promise<number> {
	const options = { finishFlush: constants.Z_SYNC_FLUSH };
	try {
		return inflateRawSync(data, { ...options, maxOutputLength: Math.min(budget, SYNC_MAX) + 1 })
			.length;
	} catch (cause) {
		if ((cause as { code?: string }).code !== 'ERR_BUFFER_TOO_LARGE') {
			throw new PdfInflationRefused('a stream that does not decode');
		}
		if (budget <= SYNC_MAX) return budget + 1;
	}
	return new Promise((resolve, reject) => {
		const inflater = createInflateRaw(options);
		let size = 0;
		inflater.on('data', (chunk: Buffer) => {
			size += chunk.length;
			if (size > budget) {
				inflater.destroy();
				resolve(size);
			}
		});
		inflater.on('end', () => resolve(size));
		inflater.on('error', () => reject(new PdfInflationRefused('a stream that does not decode')));
		inflater.end(data);
	});
}

/**
 * Refuses a PDF whose compressed streams inflate past `maxInflatedBytes`. Streams are found by
 * keyword, at both libraries' notion of where one starts, rather than by a parser of our own
 * that could disagree with theirs.
 */
export async function assertPdfInflationWithinBounds(
	bytes: Uint8Array,
	maxInflatedBytes: number
): Promise<void> {
	const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('latin1');
	// Names compared after pdf-lib's own unescaping of `#xx`.
	assertCountableFilters(
		text.replace(/#([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
	);

	let total = 0;
	// Forward-only pointers, so a file of keywords and no line breaks is not quadratic.
	let cr = 0;
	let lf = 0;
	const headerBefore = objectHeaders(text);
	let previousKeyword = -1;
	for (let at = text.indexOf('stream'); at !== -1; at = text.indexOf('stream', at + 1)) {
		const previous = previousKeyword;
		previousKeyword = at;
		// `endstream` closes a stream; neither library starts one there.
		if (text.startsWith('end', at - 3)) continue;
		const after = at + 'stream'.length;

		let pdfLib = after;
		for (const ending of [' \r\n', '\r\n', '\r', '\n']) {
			if (text.startsWith(ending, after)) {
				pdfLib += ending.length;
				break;
			}
		}
		if (cr !== -1 && cr < after) cr = text.indexOf('\r', after);
		if (lf !== -1 && lf < after) lf = text.indexOf('\n', after);
		const eol = cr === -1 ? lf : lf === -1 ? cr : Math.min(cr, lf);
		const pdfjs = eol === -1 ? pdfLib : eol + (text.startsWith('\r\n', eol) ? 2 : 1);

		for (const start of pdfjs === pdfLib ? [pdfLib] : [pdfLib, pdfjs]) {
			if (start + 2 > bytes.length || !isZlibHeader(bytes[start]!, bytes[start + 1]!)) continue;
			if (isImage(text, at, headerBefore(at), previous)) break;
			total += await inflatedSize(bytes.subarray(start + 2), maxInflatedBytes - total);
			if (total > maxInflatedBytes) throw new PdfInflationRefused('too large once unpacked');
		}
	}
}

/** What pdf-lib's decoders hold: each stage buffers its output and reads the stage before it. */
interface DecodeStage {
	ensureBuffer?: (requested: number) => Uint8Array;
	stream?: DecodeStage;
	getBytes(length: number): Uint8Array;
	decode(): Uint8Array;
}

const DECODE_CHUNK = 64 * 1024;

/**
 * pdf-lib's decoder for `stream`, every filter it knows and damaged data read as leniently as it
 * reads them. Each stage's buffer is refused before it grows past `budget`, because one deflate
 * block can inflate without limit in one step.
 */
function guardedDecoder(stream: PDFRawStream, budget: number) {
	const decoded = decodePDFRawStream(stream) as unknown as DecodeStage;
	let held = 0;
	for (let stage: DecodeStage | undefined = decoded; stage?.ensureBuffer; stage = stage.stream) {
		const ensure = stage.ensureBuffer.bind(stage);
		let asked = 0;
		stage.ensureBuffer = (requested) => {
			held += Math.max(0, requested - asked);
			asked = Math.max(asked, requested);
			if (held > budget) throw new PdfInflationRefused('too large once unpacked');
			return ensure(requested);
		};
	}
	return { decoded, held: () => held };
}

/** What pdf-lib holds to decode `stream`, refused past `budget`. */
function decodedSize(stream: PDFRawStream, budget: number): number {
	const { decoded, held } = guardedDecoder(stream, budget);
	let size = 0;
	for (let read = DECODE_CHUNK; read === DECODE_CHUNK; size += read) {
		read = decoded.getBytes(DECODE_CHUNK).length;
	}
	return Math.max(size, held());
}

/** `stream`'s decoded bytes, as pdf-lib decodes them, refused past `budget`. */
export function decodeWithinBounds(stream: PDFRawStream, budget: number): Uint8Array {
	const bytes = guardedDecoder(stream, budget).decoded.decode();
	if (bytes.length > budget) throw new PdfInflationRefused('too large once unpacked');
	return bytes;
}

/** The streams pdf-lib decodes while it loads; every other stream it keeps as bytes. */
const decodedOnLoad = (stream: PDFRawStream) => {
	const type = stream.dict.lookup(PDFName.of('Type'));
	return type === PDFName.of('ObjStm') || type === PDFName.of('XRef');
};

/**
 * `PDFDocument.load`, refusing a PDF whose object and cross-reference streams, the only ones
 * pdf-lib decodes on load, would inflate past `maxInflatedBytes`. Each is measured as pdf-lib
 * parses it, just before pdf-lib decodes it, so this and the load cannot read the file apart.
 */
export async function loadPdfWithinBounds(
	bytes: Uint8Array,
	maxInflatedBytes: number
): Promise<PDFDocument> {
	const parser = PDFParser.forBytesWithOptions(bytes, ParseSpeeds.Slow);
	const internals = parser as unknown as { parseObject(): PDFObject };
	const parseObject = internals.parseObject.bind(parser);
	let total = 0;
	// pdf-lib's parser catches what an object throws and reads on, so a refusal is kept here.
	let refused: PdfInflationRefused | undefined;
	internals.parseObject = () => {
		if (refused) throw refused;
		const object = parseObject();
		if (object instanceof PDFRawStream && decodedOnLoad(object)) {
			try {
				total += decodedSize(object, maxInflatedBytes - total);
			} catch (cause) {
				if (cause instanceof PdfInflationRefused) refused = cause;
				throw cause;
			}
			if (total > maxInflatedBytes)
				throw (refused = new PdfInflationRefused('too large once unpacked'));
		}
		return object;
	};
	const context = await parser.parseDocument();
	if (refused) throw refused;
	// What `PDFDocument.load` does with the context, with its defaults.
	const Document = PDFDocument as unknown as new (
		context: PDFContext,
		ignoreEncryption: boolean,
		updateMetadata: boolean
	) => PDFDocument;
	return new Document(context, false, true);
}
