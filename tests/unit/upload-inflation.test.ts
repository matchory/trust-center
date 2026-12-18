import mammoth from 'mammoth';
import { describe, expect, it, vi } from 'vitest';
import { IMPORT_TYPES, importAgreementBody } from '../../src/lib/server/nda/import';
import { UploadRejected } from '../../src/lib/server/upload';
import { boundedParse, CHILD_HEAP_MB, type BoundedRun } from '../helpers/bounded-child';
import {
	denseDocx,
	inflatingDocx,
	mergeRangeXlsx,
	objectStreamPdf,
	patchedXlsx
} from '../helpers/bombs';

// Mocked so a failure to refuse cannot exhaust this process's memory.
vi.mock('mammoth', () => ({
	default: {
		convertToHtml: vi.fn(async () => ({
			value: '<p>Mutual non-disclosure agreement</p>',
			messages: []
		}))
	}
}));

/** So an unbounded parse ends as a failed test, not a hung one. */
const CHILD_TIMEOUT_MS = 20_000;
/** What a refusal may cost, child start-up included. */
const REFUSAL_MS = 5_000;

function described(run: BoundedRun): string {
	const how = run.timedOut
		? `killed after the ${CHILD_TIMEOUT_MS} ms limit`
		: run.result
			? `${run.result.outcome}: ${run.result.name ?? ''} ${run.result.detail}`
			: `exited ${run.exitCode ?? run.signal} without a result (heap ${CHILD_HEAP_MB} MB)`;
	return `${how} in ${run.ms} ms\n${run.stderrTail}`;
}

describe('an upload that inflates far beyond its size is refused before it is parsed', () => {
	it('refuses a small workbook whose merge range covers millions of cells', async () => {
		const bytes = await mergeRangeXlsx('A3:J1048576');
		expect(bytes.byteLength).toBeLessThan(16 * 1024);

		const run = await boundedParse('xlsx', bytes, { timeoutMs: CHILD_TIMEOUT_MS });

		expect(run.result?.outcome, described(run)).toBe('refused');
		expect(['WorkbookRefused', 'WorkbookTooLarge', 'SheetTooLarge', 'SheetUnreadable']).toContain(
			run.result?.name
		);
		expect(run.ms).toBeLessThan(REFUSAL_MS);
	}, 60_000);

	// Elements exceljs also expands cell by cell, which the import does not
	// read: removed before loading, so the questionnaire still imports.
	it.each([
		[
			'data validation',
			{
				sheet: (xml: string) =>
					xml.replace(
						'</sheetData>',
						'</sheetData><dataValidations count="1"><dataValidation type="list" sqref="A2:J1048576">' +
							'<formula1>"Yes,No"</formula1></dataValidation></dataValidations>'
					)
			}
		],
		[
			'defined name',
			{
				workbook: (xml: string) =>
					xml.replace(
						'</sheets>',
						'</sheets><definedNames><definedName name="all">Questions!$A$1:$J$1048576</definedName></definedNames>'
					)
			}
		]
	])(
		'reads a workbook whose %s covers millions of cells',
		async (_, patch) => {
			const run = await boundedParse('xlsx', await patchedXlsx(patch), {
				timeoutMs: CHILD_TIMEOUT_MS
			});

			expect(run.result?.outcome, described(run)).toBe('accepted');
			expect(run.result?.detail).toBe('1 rows read');
			expect(run.ms).toBeLessThan(REFUSAL_MS);
		},
		60_000
	);

	it('refuses a workbook whose column span runs past the edge of a sheet', async () => {
		const bytes = await patchedXlsx({
			sheet: (xml) =>
				xml.replace(
					'<sheetData>',
					'<cols><col min="1" max="100000000" width="9"/></cols><sheetData>'
				)
		});

		const run = await boundedParse('xlsx', bytes, { timeoutMs: CHILD_TIMEOUT_MS });

		expect(run.result?.outcome, described(run)).toBe('refused');
		expect(run.result?.name).toBe('WorkbookRefused');
		expect(run.ms).toBeLessThan(REFUSAL_MS);
	}, 60_000);

	it.each([
		[
			'a merge the strip would join together',
			(xml: string) =>
				xml.replace(
					'</sheetData>',
					'</sheetData><mergeCells count="1"><mer<dataValidations/>geCell ref="A3:J1048576"/></mergeCells>'
				)
		],
		[
			'a merge behind a decoy attribute',
			(xml: string) =>
				xml.replace(
					'</sheetData>',
					`</sheetData><mergeCells count="1"><mergeCell x=" ref='A3'" ref="A3:J1048576"/></mergeCells>`
				)
		],
		[
			'a column span behind a decoy attribute',
			(xml: string) =>
				xml.replace(
					'<sheetData>',
					`<cols><col x=" max='2'" min="1" max="2000000" width="9"/></cols><sheetData>`
				)
		]
	])(
		'refuses %s',
		async (_, sheet) => {
			const run = await boundedParse('xlsx', await patchedXlsx({ sheet }), {
				timeoutMs: CHILD_TIMEOUT_MS
			});

			expect(run.result?.outcome, described(run)).toBe('refused');
			expect(run.result?.name).toBe('WorkbookRefused');
			expect(run.ms).toBeLessThan(REFUSAL_MS);
		},
		60_000
	);

	it.each(['<definedNames>', '<mergeCell ', '<col '])(
		'refuses a part of unclosed %s tags in linear time',
		async (tag) => {
			const filler = tag.repeat(Math.ceil((2 * 1024 * 1024) / tag.length));
			const run = await boundedParse('xlsx', await patchedXlsx({ sheet: (xml) => xml + filler }), {
				timeoutMs: CHILD_TIMEOUT_MS
			});

			expect(run.result?.outcome, described(run)).toBe('refused');
			expect(run.ms).toBeLessThan(REFUSAL_MS);
		},
		60_000
	);

	it('refuses an agreement DOCX that unpacks to 64 MB before converting it', async () => {
		const bytes = await inflatingDocx(64);
		expect(bytes.byteLength).toBeLessThan(1024 * 1024);

		const imported = importAgreementBody({
			filename: 'nda.docx',
			contentType: IMPORT_TYPES[1],
			bytes
		});

		await expect(imported).rejects.toBeInstanceOf(UploadRejected);
		expect(mammoth.convertToHtml).not.toHaveBeenCalled();
	});

	it('refuses an agreement DOCX whose markup is dense, inside the byte bound', async () => {
		const bytes = await denseDocx(150_000);

		const imported = importAgreementBody({
			filename: 'nda.docx',
			contentType: IMPORT_TYPES[1],
			bytes
		});

		await expect(imported).rejects.toBeInstanceOf(UploadRejected);
		expect(mammoth.convertToHtml).not.toHaveBeenCalled();
	});

	it('refuses a one-page PDF whose object stream unpacks to 128 MB', async () => {
		const bytes = await objectStreamPdf(128);
		expect(bytes.byteLength).toBeLessThan(1024 * 1024);

		const run = await boundedParse('pdf', bytes, { timeoutMs: CHILD_TIMEOUT_MS });

		expect(run.result?.outcome, described(run)).toBe('refused');
		expect(run.result?.name).toBe('UploadRejected');
		expect(run.ms).toBeLessThan(REFUSAL_MS);
	}, 60_000);
});
