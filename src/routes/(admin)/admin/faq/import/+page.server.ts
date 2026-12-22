import { createHash } from 'node:crypto';
import { fail, type RequestEvent } from '@sveltejs/kit';
import { inArray } from 'drizzle-orm';
import { nameOf } from '#lib/admin/names.ts';
import { type AdminActionFailure } from '#lib/server/admin/actions.ts';
import {
	CsvNotUtf8,
	IMPORT_ROWS_MAX,
	INFLATED_MAX_MB,
	isColumn,
	isSkipRows,
	readSheetOutline,
	readSheetRows,
	SheetTooLarge,
	SheetUnreadable,
	SKIP_ROWS_MAX,
	WorkbookTooLarge,
	type SheetOutline,
	type SheetRow
} from '#lib/server/answers/sheet.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listAnswerCategories } from '#lib/server/content/answer-categories.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { answerTranslation } from '#lib/server/db/schema/index.ts';
import { formFailure, runConsoleOperation } from '#lib/server/ops/adapters/form.ts';
import { importAnswersOp } from '#lib/server/ops/content/answers.ts';
import { QUESTION_MAX, TRANSLATION_MAX } from '#lib/server/ops/content/shared.ts';
import { readUpload, UploadRejected } from '#lib/server/upload.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import type { Actions, PageServerLoad } from './$types';
import { m } from '#lib/paraglide/messages.js';

const MB = 1024 * 1024;

/**
 * Five megabytes hold far more rows than the import takes, and never more than
 * the deployment accepts: an operator who lowered `MAX_UPLOAD_MB` lowered
 * `BODY_SIZE_LIMIT` with it, and a file between the two would otherwise be
 * answered by the adapter's bare 413 instead of this page.
 */
const maxBytes = () => Math.min(5 * MB, getConfig().maxUploadBytes);

// Browsers report a csv as text/csv, application/vnd.ms-excel (Windows with
// Excel installed), text/plain, or nothing at all. The extension decides which
// reader runs; this list only keeps obviously other files out.
const ALLOWED_TYPES = [
	'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
	'text/csv',
	'application/csv',
	'application/vnd.ms-excel',
	'text/plain',
	''
];

/** The rows the preview shows: enough to see the columns are the right ones. */
const SAMPLE_ROWS = 5;

export const load: PageServerLoad = async () => ({
	// The page's own name, for the top bar's last crumb and the tab.
	breadcrumb: m.admin_import_title(),
	categories: await listAnswerCategories(getDb()),
	locales: getConfig().locales,
	maxMb: Math.floor(maxBytes() / MB),
	unpackedMaxMb: INFLATED_MAX_MB,
	maxRows: IMPORT_ROWS_MAX,
	skipMax: SKIP_ROWS_MAX,
	questionMax: QUESTION_MAX,
	answerMax: TRANSLATION_MAX
});

type Values = {
	sheet: string;
	questionColumn: string;
	answerColumn: string;
	skipRows: string;
	locale: string;
	categoryId: string;
	tier: string;
};

type Refusal = AdminActionFailure & { values?: Values; outline?: SheetOutline; file?: string };

/** Each answer by its question, as the list names it; one with none keeps its slug on the page. */
async function questionsOf(ids: string[], locale: string): Promise<Record<string, string>> {
	if (ids.length === 0) return {};
	const rows = await getDb()
		.select({
			id: answerTranslation.answerId,
			locale: answerTranslation.locale,
			question: answerTranslation.question
		})
		.from(answerTranslation)
		.where(inArray(answerTranslation.answerId, ids));
	const byAnswer: Record<string, Record<string, string>> = {};
	for (const row of rows) (byAnswer[row.id] ??= {})[row.locale] = row.question;
	return Object.fromEntries(
		Object.entries(byAnswer).flatMap(([id, names]) => {
			const name = nameOf(names, locale, getConfig().defaultLocale);
			return name ? [[id, name]] : [];
		})
	);
}

/**
 * Reads the upload, outlines it, reads its rows with the settings the form
 * holds and runs `answers.import`: as a dry run for the preview, for real for
 * the import. The form keeps its file between the two (the page never resets
 * it), so confirming the preview sends the same file again rather than asking
 * the person to choose it again.
 *
 * The settings are the person's once they have seen this file's outline: the
 * form posts back which file and sheet its pickers were drawn for, and a
 * different one (a new file dropped, another sheet chosen) gets the outline's
 * guess instead of columns that described something else.
 */
async function run(event: RequestEvent, asked: boolean) {
	let dryRun = asked;
	const form = await readForm(event.request);
	const text = (name: string) => String(form.get(name) ?? '').trim();
	const refuse = (field: string, message: string, extra: Omit<Refusal, 'field'> = {}) =>
		fail<Refusal>(400, { field, message, ...extra });

	let upload;
	try {
		upload = await readUpload(form, 'file', { maxBytes: maxBytes(), allowedTypes: ALLOWED_TYPES });
	} catch (cause) {
		if (cause instanceof UploadRejected) return refuse('file', cause.reason);
		throw cause;
	}
	const filename = upload.filename.toLowerCase();
	const kind = filename.endsWith('.xlsx') ? 'xlsx' : filename.endsWith('.csv') ? 'csv' : null;
	if (!kind) return refuse('file', 'type');

	let outline: SheetOutline;
	try {
		// A sheet the file does not hold is one chosen for another file: the
		// first sheet is outlined instead.
		outline = await readSheetOutline(upload.bytes, kind, text('sheet') || undefined).catch(
			(cause) => {
				if (cause instanceof SheetUnreadable) return readSheetOutline(upload.bytes, kind);
				throw cause;
			}
		);
	} catch (cause) {
		if (cause instanceof WorkbookTooLarge) return refuse('file', 'unpacked');
		if (cause instanceof CsvNotUtf8) return refuse('file', 'encoding');
		return refuse('file', 'unreadable');
	}

	const file = `${upload.filename}:${upload.bytes.byteLength}:${outline.sheet ?? ''}`;
	const same = text('_outlineOf') === file;
	const values: Values = {
		sheet: outline.sheet ?? '',
		questionColumn: same ? text('questionColumn') : outline.guess.questionColumn,
		answerColumn: same ? text('answerColumn') : outline.guess.answerColumn,
		skipRows: same ? text('skipRows') : String(outline.guess.skipRows),
		// Until the person has chosen: the console's language where it is
		// enabled, the first category, and the tier a new answer gets.
		locale:
			text('locale') ||
			(getConfig().locales.includes(event.locals.locale)
				? event.locals.locale
				: getConfig().defaultLocale),
		categoryId: text('categoryId') || ((await listAnswerCategories(getDb()))[0]?.id ?? ''),
		tier: text('tier') || 'request'
	};
	const context = { values, outline, file };

	if (!isColumn(values.questionColumn)) return refuse('questionColumn', 'column', context);
	if (!isColumn(values.answerColumn)) return refuse('answerColumn', 'column', context);
	if (!isSkipRows(values.skipRows)) return refuse('skipRows', 'skip', context);

	let rows: SheetRow[];
	try {
		rows = await readSheetRows(upload.bytes, kind, {
			sheet: values.sheet || undefined,
			questionColumn: values.questionColumn,
			answerColumn: values.answerColumn,
			skipRows: Number(values.skipRows),
			maxRows: IMPORT_ROWS_MAX
		});
	} catch (cause) {
		if (cause instanceof SheetTooLarge) return refuse('file', 'too-many-rows', context);
		return refuse('file', 'unreadable', context);
	}
	if (rows.length === 0) return refuse('file', 'no-rows', context);

	// What the preview showed, as one value: the file's bytes and every setting
	// that decides what is imported. An import is only of what was previewed;
	// anything else (Enter in a field that had not been previewed yet, another
	// file chosen without JavaScript) is answered with a fresh preview instead.
	const previewed = createHash('sha256')
		.update(upload.bytes)
		.update(
			JSON.stringify([
				values.sheet,
				values.questionColumn,
				values.answerColumn,
				values.skipRows,
				values.locale,
				values.categoryId,
				values.tier
			])
		)
		.digest('hex');
	const unconfirmed = !dryRun && text('_previewed') !== previewed;
	if (unconfirmed) dryRun = true;

	try {
		// The tier and the locale are the operation's to refuse, as for an agent.
		const result = await runConsoleOperation(event, importAnswersOp, {
			categoryId: values.categoryId,
			locale: values.locale,
			tier: values.tier,
			rows,
			dryRun
		});
		return {
			result,
			conflictNames: await questionsOf(
				result.conflicts.map((conflict) => conflict.answerId),
				event.locals.locale
			),
			dryRun,
			unconfirmed,
			previewed,
			...context,
			rowCount: rows.length,
			sample: rows.slice(0, SAMPLE_ROWS).map((row) => ({
				row: row.row,
				question: row.question.slice(0, 200),
				answer: row.answer.slice(0, 200)
			}))
		};
	} catch (cause) {
		// A cell past the operation's bounds, or holding a NUL, is the only way
		// rows fail; the reason says which, as `too-long` or `nul`.
		const failure = formFailure(cause, 'file');
		return fail<Refusal>(failure.status, { ...failure.data, ...context });
	}
}

/**
 * The import is a multipart upload, which the console's form adapter cannot
 * carry, so it is hand-written over `runConsoleOperation`: the checks, the
 * transaction and the audit events are the ones an agent's `answers.import`
 * runs.
 */
export const actions: Actions = {
	preview: (event) => run(event, true),
	import: (event) => run(event, false)
};
