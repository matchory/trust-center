import { fail } from '@sveltejs/kit';
import { type AdminActionFailure } from '#lib/server/admin/actions.ts';
import {
	CsvNotUtf8,
	IMPORT_ROWS_MAX,
	INFLATED_MAX_MB,
	isColumn,
	isSkipRows,
	readSheetRows,
	SheetTooLarge,
	SheetUnreadable,
	SKIP_ROWS_MAX,
	WorkbookTooLarge
} from '#lib/server/answers/sheet.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listAnswerCategories } from '#lib/server/content/answer-categories.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { formFailure, runConsoleOperation } from '#lib/server/ops/adapters/form.ts';
import { importAnswersOp } from '#lib/server/ops/content/answers.ts';
import { QUESTION_MAX, TRANSLATION_MAX } from '#lib/server/ops/content/shared.ts';
import { readUpload, UploadRejected } from '#lib/server/upload.ts';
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

/**
 * The import is a multipart upload, which the console's form adapter cannot carry, so it is
 * hand-written over `runConsoleOperation`: the checks, the transaction and the audit
 * events are the ones an agent's `answers.import` runs. The page's fields come
 * back with a failure and a result alike, so a dry run's next step is choosing
 * the file again and not typing everything again.
 */
export const actions: Actions = {
	default: async (event) => {
		const form = await event.request.formData();
		const text = (name: string) => String(form.get(name) ?? '').trim();
		const values = {
			sheet: text('sheet'),
			questionColumn: text('questionColumn'),
			answerColumn: text('answerColumn'),
			skipRows: text('skipRows'),
			locale: text('locale'),
			categoryId: text('categoryId'),
			tier: text('tier'),
			dryRun: form.get('dryRun') !== null
		};
		const refuse = (field: string, message: string, status = 400) =>
			fail<AdminActionFailure & { values: typeof values }>(status, { field, message, values });

		if (!isColumn(values.questionColumn)) return refuse('questionColumn', 'column');
		if (!isColumn(values.answerColumn)) return refuse('answerColumn', 'column');
		if (!isSkipRows(values.skipRows)) return refuse('skipRows', 'skip');
		// The tier is the operation's to refuse, as it does for an agent.

		let upload;
		try {
			upload = await readUpload(form, 'file', {
				maxBytes: maxBytes(),
				allowedTypes: ALLOWED_TYPES
			});
		} catch (cause) {
			if (cause instanceof UploadRejected) return refuse('file', cause.message);
			throw cause;
		}
		const name = upload.filename.toLowerCase();
		const kind = name.endsWith('.xlsx') ? 'xlsx' : name.endsWith('.csv') ? 'csv' : null;
		if (!kind) return refuse('file', 'type');

		let rows;
		try {
			rows = await readSheetRows(upload.bytes, kind, {
				sheet: values.sheet || undefined,
				questionColumn: values.questionColumn,
				answerColumn: values.answerColumn,
				skipRows: Number(values.skipRows),
				maxRows: IMPORT_ROWS_MAX
			});
		} catch (cause) {
			if (cause instanceof SheetTooLarge) return refuse('file', 'too-many-rows');
			if (cause instanceof WorkbookTooLarge) return refuse('file', 'unpacked');
			if (cause instanceof CsvNotUtf8) return refuse('file', 'encoding');
			// Only the parser runs here, so whatever it throws is a file it could
			// not read; a missing sheet is the one reason worth naming.
			if (cause instanceof SheetUnreadable) return refuse('sheet', 'sheet');
			return refuse('file', 'unreadable');
		}
		if (rows.length === 0) return refuse('file', 'no-rows');

		try {
			const result = await runConsoleOperation(event, importAnswersOp, {
				categoryId: values.categoryId,
				locale: values.locale,
				tier: values.tier,
				rows,
				dryRun: values.dryRun
			});
			return { result, dryRun: values.dryRun, values };
		} catch (cause) {
			// A cell past the operation's bounds, or holding a NUL, is the only way
			// rows fail; the reason says which, as `too-long` or `nul`.
			const failure = formFailure(cause, 'file');
			return fail<AdminActionFailure & { values: typeof values }>(failure.status, {
				...failure.data,
				values
			});
		}
	}
};
