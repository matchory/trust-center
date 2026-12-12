import { Readable } from 'node:stream';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';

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

/**
 * Counts the bytes each entry really inflates to, aborting past the cap. The
 * sizes a zip declares are the attacker's to choose, so they are not read.
 */
async function assertInflatedWithinBounds(bytes: Uint8Array): Promise<void> {
	let zip: JSZip;
	try {
		zip = await JSZip.loadAsync(bytes);
	} catch {
		throw new WorkbookRefused('this is not a workbook');
	}
	const entries = Object.values(zip.files).filter((entry) => !entry.dir);
	if (entries.length > ENTRIES_MAX) throw new WorkbookRefused('too many parts');
	let total = 0;
	for (const entry of entries) {
		await new Promise<void>((resolve, reject) => {
			const stream = entry.nodeStream();
			stream.on('data', (chunk: Buffer) => {
				total += chunk.length;
				if (total > INFLATED_MAX) {
					(stream as Readable).destroy();
					reject(new WorkbookTooLarge('too large once unpacked'));
				}
			});
			stream.on('end', resolve);
			stream.on('error', reject);
		});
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

	const book = new ExcelJS.Workbook();
	let sheet: ExcelJS.Worksheet | undefined;
	if (kind === 'xlsx') {
		await assertInflatedWithinBounds(bytes);
		await book.xlsx.load(bytes as unknown as ExcelJS.Buffer);
		sheet = opts.sheet ? book.getWorksheet(opts.sheet) : book.worksheets[0];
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
