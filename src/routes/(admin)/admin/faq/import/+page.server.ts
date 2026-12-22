import { createHash } from 'node:crypto';
import { fail, type RequestEvent } from '@sveltejs/kit';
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
import { listAnswersForAdmin } from '#lib/server/content/answers.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { formFailure, runConsoleOperation } from '#lib/server/ops/adapters/form.ts';
import { importAnswersOp } from '#lib/server/ops/content/answers.ts';
import { QUESTION_MAX, TRANSLATION_MAX } from '#lib/server/ops/content/shared.ts';
import { readUpload, UploadRejected } from '#lib/server/upload.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import type { Actions, PageServerLoad } from './$types';
import { m } from '#lib/paraglide/messages.js';

const MB = 1024 * 1024;

// Never above `MAX_UPLOAD_MB`: past it the adapter answers with a bare 413 instead of this page.
const maxBytes = () => Math.min(5 * MB, getConfig().maxUploadBytes);

// Browsers also report a csv as application/vnd.ms-excel, text/plain or nothing at all.
const ALLOWED_TYPES = [
	'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
	'text/csv',
	'application/csv',
	'application/vnd.ms-excel',
	'text/plain',
	''
];

const SAMPLE_ROWS = 5;

export const load: PageServerLoad = async () => ({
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

async function questionsOf(ids: string[], locale: string): Promise<Record<string, string>> {
	const answers = await listAnswersForAdmin(getDb(), new Date(), locale, ids);
	return Object.fromEntries(
		answers.flatMap(({ id, questions }) => {
			const name = nameOf(questions, locale, getConfig().defaultLocale);
			return name ? [[id, name]] : [];
		})
	);
}

/**
 * The posted column settings count only for the file and sheet they were shown for (`_outlineOf`);
 * any other gets the outline's guess.
 */
async function run(event: RequestEvent, asked: boolean) {
	let dryRun = asked;
	const form = await readForm(event.request);
	// A sheet's name may start or end with a space, so what holds one is read as it was posted.
	const raw = (name: string) => String(form.get(name) ?? '');
	const text = (name: string) => raw(name).trim();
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
		// The sheet may have been chosen for another file: fall back to the first.
		outline = await readSheetOutline(upload.bytes, kind, raw('sheet') || undefined).catch(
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
	const same = raw('_outlineOf') === file;
	const values: Values = {
		sheet: outline.sheet ?? '',
		questionColumn: same ? text('questionColumn') : outline.guess.questionColumn,
		answerColumn: same ? text('answerColumn') : outline.guess.answerColumn,
		skipRows: same ? text('skipRows') : String(outline.guess.skipRows),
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

	// Only what was previewed is imported; anything else is answered with a fresh preview.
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
		const failure = formFailure(cause, 'file');
		return fail<Refusal>(failure.status, { ...failure.data, ...context });
	}
}

export const actions: Actions = {
	preview: (event) => run(event, true),
	import: (event) => run(event, false)
};
