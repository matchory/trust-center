import { constants, createInflateRaw, inflateRawSync } from 'node:zlib';

/** A PDF that unpacks past its bound, or is encoded in a way the bound cannot be counted for. */
export class PdfInflationRefused extends Error {}

/**
 * How many times `MAX_UPLOAD_MB` a PDF's compressed streams may inflate to in
 * all, images aside. pdf-lib inflates every object stream and xref stream on
 * load, and pdfjs (the agreement import) every content stream and font, each
 * into memory without a limit: a 1 MB upload whose one object stream inflated
 * to 1000 MB killed the server, at upload and, stored, at every watermarked
 * download. Measured, pdf-lib holds about twice what such a stream inflates
 * to, so four times the default 25 MB costs about 200 MB at worst; a real
 * document's text and fonts inflate to far less than four of the largest file
 * the deployment takes.
 */
export const PDF_INFLATION_RATIO = 4;

export const pdfInflatedMax = (maxUploadBytes: number) => PDF_INFLATION_RATIO * maxUploadBytes;

/** PDF whitespace, which unlike `\s` includes NUL. */
const WS = '[\\x00\\t\\n\\f\\r ]';
/** Where a name or keyword ends: anything that cannot continue it. */
const END = '(?![^\\x00\\t\\n\\f\\r /<>[\\]()%{}])';
const NAME = '/[^\\x00\\t\\n\\f\\r /<>[\\]()%{}]*';

/**
 * Filters the two libraries decode that expand without a zlib stream to
 * count, full names and pdfjs's abbreviations. Modern producers write Flate
 * and the image codecs; these are refused by name anywhere in the file rather
 * than decoded here, so a chain that hides a Flate stream behind one cannot
 * pass uncounted.
 */
const UNCOUNTED_FILTER = new RegExp(
	`/(?:LZWDecode|LZW|RunLengthDecode|RL|ASCII85Decode|A85|ASCIIHexDecode|AHx)${END}`
);
const FILTER_KEY = new RegExp(`/Filter${END}`, 'g');
/** A filter named directly: one name, or an array of names. */
const FILTER_VALUE = new RegExp(`${WS}*(?:${NAME}|\\[(?:${WS}*${NAME})*${WS}*\\])`, 'y');
const FLATE = new RegExp(`/(?:FlateDecode|Fl)${END}`, 'g');

/**
 * The filters as both libraries will read them: named directly (an indirect
 * one could resolve to any name, from inside a stream this scan does not
 * read), none of `UNCOUNTED_FILTER`, and Flate at most once per stream, since
 * a second layer would inflate what the first is counted for.
 */
function assertCountableFilters(names: string): void {
	if (UNCOUNTED_FILTER.test(names)) {
		throw new PdfInflationRefused('an encoding this server does not open');
	}
	for (const key of names.matchAll(FILTER_KEY)) {
		FILTER_VALUE.lastIndex = key.index + key[0].length;
		const value = FILTER_VALUE.exec(names)?.[0];
		if (value === undefined) throw new PdfInflationRefused('a filter this server does not read');
		if ((value.match(FLATE)?.length ?? 0) > 1) {
			throw new PdfInflationRefused('a stream compressed twice');
		}
	}
}

const OBJ_HEADER = new RegExp(`\\d+${WS}+\\d+${WS}+obj${END}`, 'g');
const IMAGE = new RegExp(`/Subtype${WS}*/Image${END}`);
const TYPE = new RegExp(`/Type${END}`, 'g');
const XOBJECT_TYPE = new RegExp(`/Type${WS}*/XObject${END}`, 'g');

/**
 * Whether the stream whose keyword is at `keyword` is, beyond doubt, an image:
 * neither library decodes one on the paths that read here (load, stamp, text
 * extraction), so its pixels are not counted and a report full of screenshots
 * is not refused for them. Beyond doubt means the text from the object's
 * header to the keyword holds no string, comment, hex string or name escape
 * that could hide a key, says `/Subtype /Image`, and names no `/Type` but
 * `/XObject`: an object stream that also calls itself an image is still an
 * object stream to pdf-lib.
 */
function isImage(text: string, keyword: number): boolean {
	const before = text.slice(Math.max(0, keyword - 4096), keyword);
	const header = [...before.matchAll(OBJ_HEADER)].at(-1);
	if (!header) return false;
	const head = before.slice(header.index + header[0].length);
	if (/[()%#]|endobj/.test(head) || /[<>]/.test(head.replace(/<<|>>/g, ''))) return false;
	if (!IMAGE.test(head)) return false;
	return (head.match(TYPE)?.length ?? 0) === (head.match(XOBJECT_TYPE)?.length ?? 0);
}

/** The two bytes both libraries require before a Flate stream's data (CINFO is not checked by either). */
const isZlibHeader = (a: number, b: number) => (a & 0x0f) === 8 && ((a << 8) | b) % 31 === 0;

/** Output held at once by the quick path; a stream that inflates past it is counted as it streams. */
const SYNC_MAX = 4 * 1024 * 1024;

/**
 * What one raw deflate stream inflates to, stopping past `budget`. A
 * truncated stream counts what it yields, as a lenient reader would. One that
 * does not decode is refused rather than skipped: pdfjs's inflater accepts a
 * back-reference zlib rejects, so a stream zlib gives up on early may be one
 * the libraries inflate to any size.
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
 * Refuses a PDF whose compressed streams inflate to more than
 * `maxInflatedBytes`, before a library that inflates them without a limit is
 * handed it. Streams are found by their keyword rather than by parsing the
 * file: a parser of ours that disagreed with pdf-lib's or pdfjs's about where
 * a stream starts would be a way past the bound, whereas a stray keyword costs
 * only a little counting. Each keyword is tried at both libraries' starts
 * (pdf-lib after one line ending, pdfjs after the rest of the line), and
 * every start with a zlib header is inflated and counted unless the stream is
 * an image beyond doubt (`isImage`).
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
	// The next line endings, -1 once there are none. Kept by pointers that only
	// move forward, so a file of keywords and no line breaks is not searched to
	// its end once per keyword.
	let cr = 0;
	let lf = 0;
	for (let at = text.indexOf('stream'); at !== -1; at = text.indexOf('stream', at + 1)) {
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
			if (isImage(text, at)) break;
			total += await inflatedSize(bytes.subarray(start + 2), maxInflatedBytes - total);
			if (total > maxInflatedBytes) throw new PdfInflationRefused('too large once unpacked');
		}
	}
}
