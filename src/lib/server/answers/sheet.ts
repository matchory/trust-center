import { Readable } from 'node:stream';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { SaxesParser } from 'saxes';
import { inflateWithinBounds, ZipRefused, ZipTooLarge } from '../zip-bounds';

/** More non-empty rows than the import takes in one go; the caller says how many it allows. */
export class SheetTooLarge extends Error {}

/** The file is not a workbook this server will open (not a zip, or one of thousands of parts). */
export class WorkbookRefused extends Error {}

/**
 * The workbook unpacks to more than `INFLATED_MAX_MB`. Its own class so the
 * page can say so: told the file "could not be read", a person would retry the
 * same file instead of splitting it.
 */
export class WorkbookTooLarge extends Error {}

/** What one import takes: the operation's bound and the page's, one number. */
export const IMPORT_ROWS_MAX = 2000;

/**
 * Inflated megabytes a workbook may hold in all. A 5 MB upload can be a zip
 * bomb that inflates about a thousandfold, and exceljs inflates every entry
 * fully into memory before it reads a cell; the single-container server would
 * be killed, not refused. The cap is on the heap exceljs builds, not on the
 * bytes: measured, it holds about thirty times what it inflates (10 MB took
 * about 300 MB of heap, 45 MB took 1.42 GB), so 10 MB is what one import may
 * cost a small container. A real questionnaire is well under it.
 */
export const INFLATED_MAX_MB = 10;
const INFLATED_MAX = INFLATED_MAX_MB * 1024 * 1024;
/** A workbook has tens of entries (parts, sheets, styles); thousands is not one. */
const ENTRIES_MAX = 1000;

async function openWithinBounds(bytes: Uint8Array): Promise<JSZip> {
	try {
		return await inflateWithinBounds(bytes, { maxEntries: ENTRIES_MAX, maxBytes: INFLATED_MAX });
	} catch (cause) {
		if (cause instanceof ZipRefused) throw new WorkbookRefused(cause.message);
		if (cause instanceof ZipTooLarge) throw new WorkbookTooLarge(cause.message);
		throw cause;
	}
}

/** The named sheet is not in the workbook, or a column is not a column letter. */
export class SheetUnreadable extends Error {}

/**
 * A csv that is not UTF-8: Excel's plain "CSV" is the machine's code page
 * (Windows-1252 in Germany). Refused rather than guessed, since a guess turns
 * every umlaut into another letter in an answer that is then sent out; the page
 * tells the person to save the file as "CSV UTF-8".
 */
export class CsvNotUtf8 extends Error {}

const DELIMITERS = [',', ';', '\t'] as const;

/** How many non-empty lines `csvDelimiter` reads, and how much text at most. */
const DELIMITER_LINES = 10;
const DELIMITER_SCAN = 64 * 1024;

/**
 * The delimiter of a csv, read from its first non-empty lines outside quotes:
 * whichever of comma, semicolon and tab appears the same number of times, and
 * not zero, on the most lines; then the one appearing most often in all; then
 * a comma. Excel writes semicolons where the decimal mark is a comma (German,
 * French), and read with commas a whole German questionnaire is one column.
 * One line is not enough to tell: a German header can hold a comma
 * (`Frage;Antwort (ja, nein)`), and a title row above the header none at all.
 */
export function csvDelimiter(text: string): (typeof DELIMITERS)[number] {
	const lines: Record<(typeof DELIMITERS)[number], number>[] = [];
	let counts = { ',': 0, ';': 0, '\t': 0 };
	let quoted = false;
	let content = false;
	// A csv of one long line (or none) is not walked to its end.
	for (const char of text.slice(0, DELIMITER_SCAN)) {
		if (char === '"') {
			quoted = !quoted;
			content = true;
		} else if (quoted) {
			continue;
		} else if (char === '\n' || char === '\r') {
			if (!content) continue;
			lines.push(counts);
			if (lines.length === DELIMITER_LINES) break;
			counts = { ',': 0, ';': 0, '\t': 0 };
			content = false;
		} else {
			if (char in counts) counts[char as keyof typeof counts]++;
			if (char !== ' ') content = true;
		}
	}
	if (content && lines.length < DELIMITER_LINES) lines.push(counts);

	const score = (delimiter: (typeof DELIMITERS)[number]) => {
		const agreeing = new Map<number, number>();
		let total = 0;
		for (const line of lines) {
			const n = line[delimiter];
			total += n;
			if (n > 0) agreeing.set(n, (agreeing.get(n) ?? 0) + 1);
		}
		return { lines: Math.max(0, ...agreeing.values()), total };
	};
	// A stable sort, and the comma first in `DELIMITERS`, so it wins a tie.
	return DELIMITERS.map((delimiter) => ({ delimiter, ...score(delimiter) })).sort(
		(a, b) => b.lines - a.lines || b.total - a.total
	)[0]!.delimiter;
}

export interface SheetOptions {
	/** Sheet name; the first sheet when absent. A csv has only one. */
	sheet?: string;
	/** Column letters, as a spreadsheet shows them: `B`, `AA`. */
	questionColumn: string;
	answerColumn: string;
	/** Rows above the first question: the header, usually. */
	skipRows: number;
	maxRows: number;
}

export interface SheetRow {
	/** The row's number in the sheet, as a person sees it. */
	row: number;
	question: string;
	answer: string;
}

/**
 * A cell as its reader sees it. `cell.text` is exceljs's displayed text: a
 * formula's cached result, rich text flattened, a number as written. A cell
 * merged into another is empty here, not a repeat of its master: a question
 * spanning two answer rows would otherwise be imported twice and the second
 * pass reported as a duplicate of itself, whereas an empty question is
 * counted as one nobody asked.
 */
function cellText(cell: ExcelJS.Cell): string {
	if (cell.isMerged && cell.master !== cell) return '';
	return cell.text.trim();
}

/** A column as a spreadsheet names it: one to three letters, either case. */
export const isColumn = (letters: string) => /^[A-Za-z]{1,3}$/.test(letters);

export const SKIP_ROWS_MAX = 1000;

/** Rows to skip above the first question, as the form sends them: a whole number. */
export const isSkipRows = (text: string) => /^\d{1,4}$/.test(text) && Number(text) <= SKIP_ROWS_MAX;

function columnNumber(letters: string): number {
	if (!isColumn(letters)) {
		throw new SheetUnreadable(`"${letters}" is not a column letter`);
	}
	let n = 0;
	for (const char of letters.toUpperCase()) n = n * 26 + char.charCodeAt(0) - 64;
	return n;
}

/**
 * exceljs allocates a cell for every cell a merge covers, so one whole-column merge in a few
 * kilobytes kills the process. Refused rather than stripped: `cellText` reads merges.
 */
const MERGED_CELLS_MAX = (SKIP_ROWS_MAX + IMPORT_ROWS_MAX) * 26;

/** The widest a sheet can be (XFD). exceljs builds a column object for every one a `<col>` spans. */
const COLUMNS_MAX = 16_384;

/** Parts exceljs expands cell by cell and the import never reads. */
const UNREAD = new Set(['dataValidations', 'dataValidation', 'definedNames', 'definedName']);
const UNREAD_OPEN = /<((?:[\w.-]+:)?)(dataValidations|definedNames)\b/g;

/**
 * The part without the elements exceljs expands and the import never reads. Stripped rather than
 * refused: Excel writes a whole-column validation for an ordinary Yes/No dropdown. One forward
 * pass; what it leaves is checked again by `checkPart`.
 */
function stripUnread(xml: string): string {
	let out = '';
	let kept = 0;
	UNREAD_OPEN.lastIndex = 0;
	for (let open = UNREAD_OPEN.exec(xml); open; open = UNREAD_OPEN.exec(xml)) {
		const startEnd = xml.indexOf('>', UNREAD_OPEN.lastIndex);
		if (startEnd === -1) throw new WorkbookRefused('a part this server does not read');
		let end = startEnd + 1;
		if (xml[startEnd - 1] !== '/') {
			const close = xml.indexOf(`</${open[1]}${open[2]}`, end);
			const closeEnd = close === -1 ? -1 : xml.indexOf('>', close);
			if (closeEnd === -1) throw new WorkbookRefused('a part this server does not read');
			end = closeEnd + 1;
		}
		out += xml.slice(kept, open.index);
		kept = end;
		UNREAD_OPEN.lastIndex = end;
	}
	return kept === 0 ? xml : out + xml.slice(kept);
}

/** A plain cell reference, as Excel writes one; anything else in a `ref` is refused unread. */
const CELL_RANGE = /^\$?([A-Z]{1,3})\$?(\d{1,7})(?::\$?([A-Z]{1,3})\$?(\d{1,7}))?$/i;

/**
 * Checks a part as exceljs will parse it, with the parser exceljs parses it with, so a tag or an
 * attribute cannot read one way here and another way there. Returns the cells its merges cover.
 */
function checkPart(xml: string): number {
	let merged = 0;
	const parser = new SaxesParser();
	parser.on('error', () => {
		throw new WorkbookRefused('a part this server does not read');
	});
	parser.on('opentag', ({ name, attributes }) => {
		const local = name.slice(name.indexOf(':') + 1);
		if (UNREAD.has(local)) {
			throw new WorkbookRefused('a validation or name this server does not read');
		}
		if (local === 'mergeCell') {
			const range = CELL_RANGE.exec(String(attributes.ref ?? ''));
			if (!range) throw new WorkbookRefused('a merged range this server does not read');
			const [, left, top, right = left, bottom = top] = range;
			const width = Math.abs(columnNumber(right!) - columnNumber(left!)) + 1;
			const height = Math.abs(Number(bottom) - Number(top)) + 1;
			merged += width * height;
			if (merged > MERGED_CELLS_MAX) throw new WorkbookRefused('too many merged cells');
		}
		if (local === 'col') {
			for (const bound of [attributes.min, attributes.max]) {
				if (bound === undefined) continue;
				const value = String(bound);
				if (!(/^\d{1,5}$/.test(value) && Number(value) <= COLUMNS_MAX)) {
					throw new WorkbookRefused('a column span past the edge of a sheet');
				}
			}
		}
	});
	parser.write(xml).close();
	return merged;
}

/**
 * The workbook as exceljs may load it. Every XML part is checked, because exceljs matches part
 * names without anchoring them.
 */
async function boundedWorkbook(zip: JSZip): Promise<Uint8Array | null> {
	let merged = 0;
	let changed = false;
	for (const entry of Object.values(zip.files)) {
		if (entry.dir || !entry.name.includes('.xml')) continue;
		const xml = await entry.async('string');
		const stripped = stripUnread(xml);
		merged += checkPart(stripped);
		if (merged > MERGED_CELLS_MAX) throw new WorkbookRefused('too many merged cells');
		if (stripped !== xml) {
			zip.file(entry.name, stripped);
			changed = true;
		}
	}
	return changed ? new Uint8Array(await zip.generateAsync({ type: 'uint8array' })) : null;
}

/**
 * The question and answer columns of a spreadsheet, row by row, for the
 * import of past questionnaires. A row with neither is dropped; a row with
 * one is kept so the import can say it was incomplete rather than lose it.
 * A csv's cells are kept as written (`map`): exceljs would otherwise turn
 * `007` into 7 and a date into a Date, and the answer a person typed is not
 * ours to reformat.
 */
export async function readSheetRows(
	bytes: Uint8Array,
	kind: 'xlsx' | 'csv',
	opts: SheetOptions
): Promise<SheetRow[]> {
	const questionColumn = columnNumber(opts.questionColumn);
	const answerColumn = columnNumber(opts.answerColumn);
	const { sheet } = await openSheet(bytes, kind, opts.sheet);

	const rows: SheetRow[] = [];
	// Absolute row numbers: `eachRow` skips rows that hold nothing, which is
	// what makes a blank line free, and numbers the rest as the sheet does.
	sheet.eachRow({ includeEmpty: false }, (row, number) => {
		if (number <= opts.skipRows) return;
		const question = cellText(row.getCell(questionColumn));
		const answer = cellText(row.getCell(answerColumn));
		if (!question && !answer) return;
		if (rows.length >= opts.maxRows) throw new SheetTooLarge();
		rows.push({ row: number, question, answer });
	});
	return rows;
}

/** How much of a sheet the outline reads: its first rows, its first columns. */
const OUTLINE_ROWS = 10;
const OUTLINE_COLUMNS = 26;
/** A sample is a hint at what a column holds, not its content. */
const SAMPLE_LENGTH = 60;

// A header names its column in a word or two: "Frage", "Question text". The
// word must be whole, or "Questionnaire" over the sheet and "Fragebogen" would
// read as the question column's header.
const QUESTION_HEADER = /^(fragen?|questions?)\b/i;
const ANSWER_HEADER = /^(antwort(en)?|answers?|responses?|repl(y|ies))\b/i;

export interface SheetOutline {
	/** The workbook's sheets, in its order; empty for a csv, which has one unnamed. */
	sheets: string[];
	/** The sheet outlined: the one asked for, else the first. */
	sheet: string | null;
	/** Each column that holds text in the first rows, with the first text it holds. */
	columns: { letter: string; sample: string }[];
	/**
	 * A guess at the settings, for the person to correct: the row whose cells
	 * read as a header (and so is skipped), and the columns under it whose
	 * header names a question and an answer, else the first two with text.
	 */
	guess: { questionColumn: string; answerColumn: string; skipRows: number };
}

const letterOf = (n: number) => {
	let letters = '';
	for (let rest = n; rest > 0; rest = Math.floor((rest - 1) / 26)) {
		letters = String.fromCharCode(65 + ((rest - 1) % 26)) + letters;
	}
	return letters;
};

/**
 * What a spreadsheet holds, for the import's pickers: its sheets, and the
 * columns of one with a sample of each, so a person chooses "B: Antwort" rather
 * than typing a letter they have to look up. The same bounds as
 * `readSheetRows`, which reads the rows once the choice is made.
 */
export async function readSheetOutline(
	bytes: Uint8Array,
	kind: 'xlsx' | 'csv',
	sheetName?: string
): Promise<SheetOutline> {
	const { sheet, sheets } = await openSheet(bytes, kind, sheetName);
	const texts = new Map<number, string>();
	let header: { row: number; question?: number; answer?: number } | null = null;
	let seen = 0;
	sheet.eachRow({ includeEmpty: false }, (row, number) => {
		if (seen++ >= OUTLINE_ROWS) return;
		const found: { question?: number; answer?: number } = {};
		for (let column = 1; column <= OUTLINE_COLUMNS; column++) {
			const text = cellText(row.getCell(column));
			if (!text) continue;
			if (!texts.has(column)) texts.set(column, text.slice(0, SAMPLE_LENGTH));
			if (text.length <= 40 && found.question === undefined && QUESTION_HEADER.test(text)) {
				found.question = column;
			} else if (text.length <= 40 && found.answer === undefined && ANSWER_HEADER.test(text)) {
				found.answer = column;
			}
		}
		if (!header && found.question !== undefined) header = { row: number, ...found };
	});
	const used = [...texts.keys()].sort((a, b) => a - b);
	const h = header as { row: number; question?: number; answer?: number } | null;
	const question = h?.question ?? used[0] ?? 1;
	const answer = h?.answer ?? used.find((column) => column > question) ?? question + 1;
	return {
		sheets,
		sheet: kind === 'xlsx' ? sheet.name : null,
		columns: used.map((column) => ({ letter: letterOf(column), sample: texts.get(column)! })),
		guess: {
			questionColumn: letterOf(question),
			answerColumn: letterOf(answer),
			skipRows: h?.row ?? 0
		}
	};
}

/** The workbook's sheet by name (the first when none is named), within the bounds. */
async function openSheet(
	bytes: Uint8Array,
	kind: 'xlsx' | 'csv',
	sheetName?: string
): Promise<{ sheet: ExcelJS.Worksheet; sheets: string[] }> {
	const book = new ExcelJS.Workbook();
	let sheet: ExcelJS.Worksheet | undefined;
	if (kind === 'xlsx') {
		const workbook = (await boundedWorkbook(await openWithinBounds(bytes))) ?? bytes;
		await book.xlsx.load(workbook as unknown as ExcelJS.Buffer);
		sheet = sheetName ? book.getWorksheet(sheetName) : book.worksheets[0];
	} else {
		let text: string;
		try {
			// Strict, and the BOM Excel's "CSV UTF-8" starts with is dropped (the
			// decoder's default), so it is not read into the first header cell.
			text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
		} catch {
			throw new CsvNotUtf8('this csv is not UTF-8');
		}
		// The bytes themselves, which the strict decode has just proved are the
		// text, rather than the text encoded again.
		const bom = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
		const body = Buffer.from(bytes.buffer, bytes.byteOffset + bom, bytes.byteLength - bom);
		sheet = await book.csv.read(Readable.from(body), {
			map: (value: unknown) => value,
			parserOptions: { delimiter: csvDelimiter(text) }
		});
	}
	if (!sheet) throw new SheetUnreadable('there is no such sheet');
	return { sheet, sheets: kind === 'xlsx' ? book.worksheets.map((item) => item.name) : [] };
}
