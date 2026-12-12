import { fail } from '@sveltejs/kit';
import { type AdminActionFailure } from '#lib/server/admin/actions.ts';
import {
	IMPORT_ROWS_MAX,
	INFLATED_MAX_MB,
	readSheetRows,
	SheetTooLarge,
	SheetUnreadable,
	WorkbookTooLarge
} from '#lib/server/answers/sheet.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listAnswerCategories } from '#lib/server/content/answer-categories.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { formFailure } from '#lib/server/ops/adapters/form.ts';
import { importAnswersOp } from '#lib/server/ops/content/answers.ts';
import { NUL_REFUSAL } from '#lib/server/ops/content/shared.ts';
import { OpError } from '#lib/server/ops/errors.ts';
import { runOperation } from '#lib/server/ops/run.ts';
import { readUpload, UploadRejected } from '#lib/server/upload.ts';
import { ANSWER_TIERS } from '#lib/content-types.ts';
import type { Actions, PageServerLoad } from './$types';

const MB = 1024 * 1024;
const COLUMN = /^[A-Za-z]{1,3}$/;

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
	categories: await listAnswerCategories(getDb()),
	locales: getConfig().locales,
	maxMb: Math.floor(maxBytes() / MB),
	unpackedMaxMb: INFLATED_MAX_MB,
	maxRows: IMPORT_ROWS_MAX
});

/**
 * The import is a multipart upload, which the console's form adapter cannot carry, so it is
 * hand-written over `runOperation`: the checks, the transaction and the audit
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

		if (!COLUMN.test(values.questionColumn)) return refuse('questionColumn', 'column');
		if (!COLUMN.test(values.answerColumn)) return refuse('answerColumn', 'column');
		if (!/^\d{1,4}$/.test(values.skipRows) || Number(values.skipRows) > 1000) {
			return refuse('skipRows', 'skip');
		}
		if (!(ANSWER_TIERS as readonly string[]).includes(values.tier)) {
			return refuse('tier', 'tier');
		}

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
			// Only the parser runs here, so whatever it throws is a file it could
			// not read; a missing sheet is the one reason worth naming.
			if (cause instanceof SheetUnreadable) return refuse('sheet', 'sheet');
			return refuse('file', 'unreadable');
		}
		if (rows.length === 0) return refuse('file', 'no-rows');

		try {
			const result = await runOperation(
				importAnswersOp,
				{ staffId: event.locals.staff!.id, via: { kind: 'console' } },
				{
					categoryId: values.categoryId,
					locale: values.locale,
					tier: values.tier,
					rows,
					dryRun: values.dryRun
				},
				{ locale: event.locals.locale, ip: clientIp(event) ?? undefined }
			);
			return { result, dryRun: values.dryRun, values };
		} catch (cause) {
			if (cause instanceof OpError && cause.code === 'invalid') {
				const field = cause.field?.split('.')[0];
				// A cell past the operation's bounds, or holding a NUL, is the only way
				// rows fail; the two are told apart so the page says which.
				if (field === 'rows') {
					return refuse('rows', cause.detail === NUL_REFUSAL ? 'nul' : 'too-long');
				}
			}
			const failure = formFailure(cause, 'file');
			return fail<AdminActionFailure & { values: typeof values }>(failure.status, {
				...failure.data,
				values
			});
		}
	}
};
