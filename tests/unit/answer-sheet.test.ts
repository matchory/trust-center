import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import {
	CsvNotUtf8,
	csvDelimiter,
	isSkipRows,
	readSheetOutline,
	readSheetRows,
	SheetTooLarge,
	WorkbookRefused,
	WorkbookTooLarge
} from '../../src/lib/server/answers/sheet';

const OPTS = { questionColumn: 'A', answerColumn: 'B', skipRows: 0, maxRows: 2000 };

async function xlsx(build: (sheet: ExcelJS.Worksheet, book: ExcelJS.Workbook) => void) {
	const book = new ExcelJS.Workbook();
	build(book.addWorksheet('Fragen'), book);
	return new Uint8Array(await book.xlsx.writeBuffer());
}

const csv = (text: string) => new TextEncoder().encode(text);

describe('readSheetRows', () => {
	it('skips the header with skipRows and numbers rows as the sheet does', async () => {
		const bytes = await xlsx((sheet) => {
			sheet.addRow(['Question', 'Answer']);
			sheet.addRow(['Do you encrypt data?', 'Yes.']);
		});
		expect(await readSheetRows(bytes, 'xlsx', { ...OPTS, skipRows: 1 })).toEqual([
			{ row: 2, question: 'Do you encrypt data?', answer: 'Yes.' }
		]);
	});

	it('drops rows where both cells are empty and trims', async () => {
		const bytes = await xlsx((sheet) => {
			sheet.addRow(['  Q1  ', '  A1 ']);
			sheet.addRow([]);
			sheet.addRow(['', '   ']);
			sheet.addRow(['Q2', '']);
		});
		expect(await readSheetRows(bytes, 'xlsx', OPTS)).toEqual([
			{ row: 1, question: 'Q1', answer: 'A1' },
			{ row: 4, question: 'Q2', answer: '' }
		]);
	});

	it('reads a formula as its result, rich text as plain text and a number as shown', async () => {
		const bytes = await xlsx((sheet) => {
			sheet.getCell('A1').value = { formula: '"Do you "&"log?"', result: 'Do you log?' };
			sheet.getCell('B1').value = {
				richText: [{ text: 'Yes, ' }, { text: 'for a year.', font: { bold: true } }]
			};
			sheet.getCell('A2').value = 'Retention in days';
			sheet.getCell('B2').value = 365;
		});
		expect(await readSheetRows(bytes, 'xlsx', OPTS)).toEqual([
			{ row: 1, question: 'Do you log?', answer: 'Yes, for a year.' },
			{ row: 2, question: 'Retention in days', answer: '365' }
		]);
	});

	it('gives a merged cell to its first row only', async () => {
		const bytes = await xlsx((sheet) => {
			sheet.getCell('A1').value = 'Do you encrypt?';
			sheet.getCell('B1').value = 'At rest: yes.';
			sheet.getCell('B2').value = 'In transit: yes.';
			sheet.mergeCells('A1:A2');
		});
		expect(await readSheetRows(bytes, 'xlsx', OPTS)).toEqual([
			{ row: 1, question: 'Do you encrypt?', answer: 'At rest: yes.' },
			{ row: 2, question: '', answer: 'In transit: yes.' }
		]);
	});

	it('picks a sheet by name and columns by letter', async () => {
		const bytes = await xlsx((_sheet, book) => {
			const other = book.addWorksheet('Antworten');
			other.getCell('C1').value = 'Q';
			other.getCell('E1').value = 'A';
		});
		expect(
			await readSheetRows(bytes, 'xlsx', {
				...OPTS,
				sheet: 'Antworten',
				questionColumn: 'C',
				answerColumn: 'E'
			})
		).toEqual([{ row: 1, question: 'Q', answer: 'A' }]);
	});

	it('reads a csv with quoted commas and newlines', async () => {
		const rows = await readSheetRows(
			csv('"Do you, really, encrypt?","Yes.\nAlways."\nSecond,"Said ""no"""\n'),
			'csv',
			OPTS
		);
		expect(rows).toEqual([
			{ row: 1, question: 'Do you, really, encrypt?', answer: 'Yes.\nAlways.' },
			{ row: 2, question: 'Second', answer: 'Said "no"' }
		]);
	});

	it("reads German Excel's semicolon csv, a comma inside a field included", async () => {
		const rows = await readSheetRows(
			csv('Frage;Antwort\nVerschlüsseln Sie Daten?;Ja, mit AES-256, im Ruhezustand.\n'),
			'csv',
			{ ...OPTS, skipRows: 1 }
		);
		expect(rows).toEqual([
			{ row: 2, question: 'Verschlüsseln Sie Daten?', answer: 'Ja, mit AES-256, im Ruhezustand.' }
		]);
	});

	it('reads a tab-separated csv', async () => {
		const text = 'Question\tAnswer\nQ1\tYes, always.\nQ2\tNo; never.\n';
		expect(await readSheetRows(csv(text), 'csv', { ...OPTS, skipRows: 1 })).toEqual([
			{ row: 2, question: 'Q1', answer: 'Yes, always.' },
			{ row: 3, question: 'Q2', answer: 'No; never.' }
		]);
	});

	it('takes the delimiter that splits most lines alike, outside quotes, a comma when tied', () => {
		// Blank lines and delimiters inside quotes are not counted.
		expect(csvDelimiter('\n\n"a;b;c",d,e\n"x;y",z,w\n')).toBe(',');
		expect(csvDelimiter('"a,b,c";d')).toBe(';');
		expect(csvDelimiter('one cell')).toBe(',');
		expect(csvDelimiter('a;b,c')).toBe(',');
		// One line each, alike on none: the one appearing most often.
		expect(csvDelimiter('a,b,c\nx;y;z;w')).toBe(';');
		// A newline inside quotes does not end the line.
		expect(csvDelimiter('a;"b\nc,d,e"\nf;g')).toBe(';');
	});

	it('reads a German header with a comma in it as semicolon-separated', () => {
		const text = 'Frage;Antwort (ja, nein)\nQ1;Ja\nQ2;Nein\nQ3;Ja, immer\n';
		expect(csvDelimiter(text)).toBe(';');
	});

	it('looks past a title row without delimiters', async () => {
		const text = 'Sicherheitsfragebogen 2026\nFrage;Antwort\nQ1;Ja\nQ2;Nein\n';
		expect(csvDelimiter(text)).toBe(';');
		expect(await readSheetRows(csv(text), 'csv', { ...OPTS, skipRows: 2 })).toEqual([
			{ row: 3, question: 'Q1', answer: 'Ja' },
			{ row: 4, question: 'Q2', answer: 'Nein' }
		]);
	});

	it('reads no further than the first ten non-empty lines', () => {
		const text = 'a,b\n'.repeat(10) + 'a;b;c\n'.repeat(20);
		expect(csvDelimiter(text)).toBe(',');
	});

	it("drops the BOM Excel's CSV UTF-8 starts with", async () => {
		const bytes = new Uint8Array([0xef, 0xbb, 0xbf, ...csv('Question;Answer\n')]);
		expect(await readSheetRows(bytes, 'csv', OPTS)).toEqual([
			{ row: 1, question: 'Question', answer: 'Answer' }
		]);
	});

	it('refuses a csv that is not UTF-8, such as Windows-1252', async () => {
		// "Gerät;Ja" with the ä as 0xE4, as German Excel's plain "CSV" saves it.
		const bytes = new Uint8Array([...csv('Ger'), 0xe4, ...csv('t;Ja\n')]);
		await expect(readSheetRows(bytes, 'csv', OPTS)).rejects.toBeInstanceOf(CsvNotUtf8);
	});

	it('keeps csv cells as written, numbers and dates included', async () => {
		expect(await readSheetRows(csv('Retention,007\nSince,2024-01-02\n'), 'csv', OPTS)).toEqual([
			{ row: 1, question: 'Retention', answer: '007' },
			{ row: 2, question: 'Since', answer: '2024-01-02' }
		]);
	});

	it('refuses more non-empty rows than maxRows, blank rows not counting', async () => {
		const bytes = await xlsx((sheet) => {
			sheet.addRow(['a', 'b']);
			sheet.addRow([]);
			sheet.addRow(['c', 'd']);
			sheet.addRow(['e', 'f']);
		});
		await expect(readSheetRows(bytes, 'xlsx', { ...OPTS, maxRows: 2 })).rejects.toThrow(
			SheetTooLarge
		);
		expect(await readSheetRows(bytes, 'xlsx', { ...OPTS, maxRows: 3 })).toHaveLength(3);
	});

	it('imports a text cell that looks like a formula verbatim', async () => {
		const bytes = await xlsx((sheet) => {
			sheet.getCell('A1').value = '=1+1';
			sheet.getCell('B1').value = '=HYPERLINK("http://x")';
		});
		expect(await readSheetRows(bytes, 'xlsx', OPTS)).toEqual([
			{ row: 1, question: '=1+1', answer: '=HYPERLINK("http://x")' }
		]);
		expect(await readSheetRows(csv('=1+1,+2\n'), 'csv', OPTS)).toEqual([
			{ row: 1, question: '=1+1', answer: '+2' }
		]);
	});

	it('refuses a workbook that inflates past the cap, by counting what it inflates to', async () => {
		const zip = new JSZip();
		// 11 MB of zeros deflate to about 11 KB, whatever size the zip declares.
		zip.file('bomb.bin', Buffer.alloc(11 * 1024 * 1024), { compression: 'DEFLATE' });
		const bomb = new Uint8Array(await zip.generateAsync({ type: 'uint8array' }));
		expect(bomb.length).toBeLessThan(1024 * 1024);
		await expect(readSheetRows(bomb, 'xlsx', OPTS)).rejects.toThrow(WorkbookTooLarge);
	});

	it('refuses a workbook of more than a thousand parts, however small', async () => {
		const zip = new JSZip();
		for (let i = 0; i < 1001; i++) zip.file(`part${i}.xml`, '<x/>');
		const bytes = new Uint8Array(await zip.generateAsync({ type: 'uint8array' }));
		await expect(readSheetRows(bytes, 'xlsx', OPTS)).rejects.toThrow(WorkbookRefused);
	});
});

describe('readSheetOutline', () => {
	it('lists the sheets and offers the columns by what they hold, with the header found', async () => {
		const bytes = await xlsx((sheet, book) => {
			sheet.addRow(['Fragebogen 2026']);
			sheet.addRow(['Nr.', 'Antwort', 'Frage']);
			sheet.addRow([1, 'Ja.', 'Verschlüsseln Sie Daten?']);
			book.addWorksheet('Notizen').addRow(['Intern']);
		});
		expect(await readSheetOutline(bytes, 'xlsx')).toEqual({
			sheets: ['Fragen', 'Notizen'],
			sheet: 'Fragen',
			columns: [
				{ letter: 'A', sample: 'Fragebogen 2026' },
				{ letter: 'B', sample: 'Antwort' },
				{ letter: 'C', sample: 'Frage' }
			],
			// "Fragebogen" over the sheet is no header: the word must be whole.
			guess: { questionColumn: 'C', answerColumn: 'B', skipRows: 2 }
		});
		expect((await readSheetOutline(bytes, 'xlsx', 'Notizen')).sheet).toBe('Notizen');
	});

	it('guesses the first two columns with text and skips nothing without a header', async () => {
		expect(await readSheetOutline(csv(',Do you log?,Yes.\n'), 'csv')).toEqual({
			sheets: [],
			sheet: null,
			columns: [
				{ letter: 'B', sample: 'Do you log?' },
				{ letter: 'C', sample: 'Yes.' }
			],
			guess: { questionColumn: 'B', answerColumn: 'C', skipRows: 0 }
		});
	});
});

describe('isSkipRows', () => {
	it('takes a whole number from 0 to 1000, as typed', () => {
		for (const text of ['0', '1', '1000']) expect(isSkipRows(text), text).toBe(true);
		for (const text of ['', '-1', '1.5', '1001', '9999', '01000x', ' 1', '1e3']) {
			expect(isSkipRows(text), text).toBe(false);
		}
	});
});
