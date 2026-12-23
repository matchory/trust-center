import { Readable } from 'node:stream';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { SaxesParser } from 'saxes';
import { inflateWithinBounds, ZipRefused, ZipTooLarge } from '../zip-bounds';

export class SheetTooLarge extends Error {}

export class WorkbookRefused extends Error {}

export class WorkbookTooLarge extends Error {}

export const IMPORT_ROWS_MAX = 2000;

/**
 * A 5 MB upload can be a zip bomb, and exceljs inflates it all into memory, holding about thirty
 * times what it inflates.
 */
export const INFLATED_MAX_MB = 10;
const INFLATED_MAX = INFLATED_MAX_MB * 1024 * 1024;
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

export class SheetUnreadable extends Error {}

export class CsvNotUtf8 extends Error {}

const DELIMITERS = [',', ';', '\t'] as const;

const DELIMITER_LINES = 10;
const DELIMITER_SCAN = 64 * 1024;

/**
 * Excel writes semicolons where the decimal mark is a comma. Several lines are read because a title
 * row or a header with a comma in it would mislead one.
 */
export function csvDelimiter(text: string): (typeof DELIMITERS)[number] {
	const lines: Record<(typeof DELIMITERS)[number], number>[] = [];
	let counts = { ',': 0, ';': 0, '\t': 0 };
	let quoted = false;
	let content = false;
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
	return DELIMITERS.map((delimiter) => ({ delimiter, ...score(delimiter) })).sort(
		(a, b) => b.lines - a.lines || b.total - a.total
	)[0]!.delimiter;
}

export interface SheetOptions {
	sheet?: string;
	questionColumn: string;
	answerColumn: string;
	skipRows: number;
	maxRows: number;
}

export interface SheetRow {
	row: number;
	question: string;
	answer: string;
}

/** A merged cell reads as empty, not as its master: a merged question would be imported twice. */
function cellText(cell: ExcelJS.Cell): string {
	if (cell.isMerged && cell.master !== cell) return '';
	return plainText(cell.value).trim();
}

/** Not `cell.text`: for a link on a number, a date or nothing, exceljs returns no string there. */
function plainText(value: unknown): string {
	if (value === null || value === undefined) return '';
	if (value instanceof Date) {
		if (Number.isNaN(value.getTime())) return '';
		return value.toISOString().slice(0, 16).replace('T', ' ').replace(' 00:00', '');
	}
	if (typeof value !== 'object') return String(value);
	if ('richText' in value)
		return (value.richText as { text: string }[]).map((r) => r.text).join('');
	if ('hyperlink' in value) return plainText((value as { text?: unknown }).text);
	if ('error' in value) return String(value.error);
	return plainText((value as { result?: unknown }).result);
}

export const isColumn = (letters: string) => /^[A-Za-z]{1,3}$/.test(letters);

export const SKIP_ROWS_MAX = 1000;

export const isSkipRows = (text: string) => /^\d{1,4}$/.test(text) && Number(text) <= SKIP_ROWS_MAX;

function columnNumber(letters: string): number {
	if (!isColumn(letters)) {
		throw new SheetUnreadable(`"${letters}" is not a column letter`);
	}
	let n = 0;
	for (const char of letters.toUpperCase()) n = n * 26 + char.charCodeAt(0) - 64;
	return n;
}

/** exceljs allocates every cell a merge covers, so one whole-column merge can exhaust memory. */
const MERGED_CELLS_MAX = (SKIP_ROWS_MAX + IMPORT_ROWS_MAX) * 26;

/** exceljs builds a column object for every column a `<col>` spans. */
const COLUMNS_MAX = 16_384;

const UNREAD = new Set(['dataValidations', 'dataValidation', 'definedNames', 'definedName']);
const UNREAD_OPEN = /<((?:[\w.-]+:)?)(dataValidations|definedNames)\b/g;

/** Stripped, not refused: Excel writes a whole-column validation for an ordinary Yes/No dropdown. */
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

const CELL_RANGE = /^\$?([A-Z]{1,3})\$?(\d{1,7})(?::\$?([A-Z]{1,3})\$?(\d{1,7}))?$/i;

/** Uses the parser exceljs uses, so a tag cannot read one way here and another way there. */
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

/** Checks every XML part, because exceljs matches part names without anchoring them. */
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

/** A csv's cells stay as written (`map`): exceljs would turn `007` into 7 and a date into a Date. */
export async function readSheetRows(
	bytes: Uint8Array,
	kind: 'xlsx' | 'csv',
	opts: SheetOptions
): Promise<SheetRow[]> {
	const questionColumn = columnNumber(opts.questionColumn);
	const answerColumn = columnNumber(opts.answerColumn);
	const { sheet } = await openSheet(bytes, kind, opts.sheet);

	const rows: SheetRow[] = [];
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

/** Below these rows a header must name both columns, or a question starting with the word is one. */
const LONE_HEADER_ROWS = 10;
/** The page lists every column in two selects, and a sheet can have thousands. */
const OUTLINE_COLUMNS_MAX = 500;
const SAMPLE_LENGTH = 60;

// The word must be whole, or "Questionnaire" and "Fragebogen" would read as headers.
const QUESTION_HEADER = /^(fragen?|questions?)\b/i;
/** "Question ID", "Frage-Nr.": it numbers the questions. */
const NUMBER_HEADER =
	/^(fragen?|questions?)[\s:/.(_-]*((ids?|identifier|nos?|nr|numbers?|nummern?|ref(erence)?)\b|#)/i;
const ANSWER_HEADER = /^(antwort(en)?|answers?|responses?|repl(y|ies))\b/i;

export interface SheetOutline {
	sheets: string[];
	sheet: string | null;
	columns: { letter: string; sample: string }[];
	guess: { questionColumn: string; answerColumn: string; skipRows: number };
}

interface Header {
	row: number;
	question?: number;
	answer?: number;
}

const isQuestion = (text: string) => QUESTION_HEADER.test(text) && !NUMBER_HEADER.test(text);

const letterOf = (n: number) => {
	let letters = '';
	for (let rest = n; rest > 0; rest = Math.floor((rest - 1) / 26)) {
		letters = String.fromCharCode(65 + ((rest - 1) % 26)) + letters;
	}
	return letters;
};

export async function readSheetOutline(
	bytes: Uint8Array,
	kind: 'xlsx' | 'csv',
	sheetName?: string
): Promise<SheetOutline> {
	const { sheet, sheets } = await openSheet(bytes, kind, sheetName);
	const texts = new Map<number, string>();
	let header: Header | undefined;
	let seen = 0;
	sheet.eachRow({ includeEmpty: false }, (row, number) => {
		seen++;
		const found: Omit<Header, 'row'> = {};
		let numbers: number | undefined;
		let beside: number | undefined;
		row.eachCell({ includeEmpty: false }, (cell, column) => {
			const wanted = !texts.has(column) && texts.size < OUTLINE_COLUMNS_MAX;
			if (!wanted && number > SKIP_ROWS_MAX) return;
			const text = cellText(cell);
			if (!text) return;
			if (wanted) texts.set(column, text.slice(0, SAMPLE_LENGTH));
			if (text.length > 40) return;
			if (NUMBER_HEADER.test(text)) numbers ??= column;
			else if (numbers !== undefined && !found.answer && !ANSWER_HEADER.test(text)) beside = column;
			if (found.question === undefined && isQuestion(text)) found.question = column;
			else if (found.answer === undefined && ANSWER_HEADER.test(text)) found.answer = column;
		});
		// "Question No. | Requirement | Answer": the texts stand right before the answers.
		if (found.answer !== undefined) found.question ??= beside ?? numbers;
		if (found.question === undefined || number > SKIP_ROWS_MAX || header?.answer) return;
		if (found.answer || (!header && seen <= LONE_HEADER_ROWS)) header = { row: number, ...found };
	});
	const used = [...texts.keys()].sort((a, b) => a - b);
	const h = header as Header | undefined;
	const question = h?.question ?? used[0] ?? 1;
	const answer = h?.answer ?? used.find((column) => column > question) ?? question + 1;
	return {
		sheets,
		sheet: kind === 'xlsx' ? sheet.name : null,
		columns: [...new Set([...used, question, answer])]
			.sort((a, b) => a - b)
			.map((column) => ({ letter: letterOf(column), sample: texts.get(column) ?? '' })),
		guess: {
			questionColumn: letterOf(question),
			answerColumn: letterOf(answer),
			skipRows: h?.row ?? 0
		}
	};
}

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
			text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
		} catch {
			throw new CsvNotUtf8('this csv is not UTF-8');
		}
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
