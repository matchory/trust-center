import { error, fail, redirect } from '@sveltejs/kit';
import { nameOf, namesFrom } from '#lib/admin/names.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { documentGroupIds, listGroups } from '#lib/server/access/groups.ts';
import { documentGrantCount } from '#lib/server/access/grants.ts';
import type { AdminActionFailure } from '#lib/server/admin/actions.ts';
import { queryEvents } from '#lib/server/audit/index.ts';
import { auditHistory } from '#lib/server/audit/subject-names.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDocumentForAdmin, listCategories } from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { formAction, formFailure, translationsFromForm } from '#lib/server/ops/adapters/form.ts';
import {
	deleteDocumentFileOp,
	deleteDocumentOp,
	setDocumentStatus,
	setDocumentTranslations,
	updateDocumentOp,
	uploadDocumentFile
} from '#lib/server/ops/content/documents.ts';
import { OpError } from '#lib/server/ops/errors.ts';
import { runOperation } from '#lib/server/ops/run.ts';
import { readUpload, UploadRejected } from '#lib/server/upload.ts';
import type { Actions, PageServerLoad } from './$types';

const ALLOWED_UPLOAD_TYPES = ['application/pdf'] as const;

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	const doc = await getDocumentForAdmin(db, params.id);
	if (!doc) error(404, 'Document not found');

	const [categories, groups, groupIds, liveGrantCount, events] = await Promise.all([
		listCategories(db),
		listGroups(db),
		documentGroupIds(db, params.id),
		// A6's take-down warning. §4-live, so an inert grant's holder counts:
		// they were invited to this document and would lose it.
		documentGrantCount(db, params.id),
		queryEvents(db, { subjectType: 'document', subjectId: params.id, limit: 5 })
	]);

	return {
		document: doc,
		breadcrumb:
			nameOf(namesFrom(doc.translations, 'title'), locals.locale, getConfig().defaultLocale) ??
			doc.slug,
		categories,
		groups,
		groupIds,
		liveGrantCount,
		/**
		 * A6's History block, projected by `auditHistory` so no `ip` or `ua`
		 * reaches the browser.
		 *
		 * `subjectType: 'document'` deliberately, which means file uploads and
		 * deletions are **not** here: those are recorded against
		 * `document_file` with the document id in `meta`. The block is about the
		 * document's own life — published, archived, retitled — and the file list
		 * above it already says what files exist.
		 */
		history: await auditHistory(db, events)
	};
};

function optionalDate(value: FormDataEntryValue | null): string | null {
	return String(value ?? '').trim() || null;
}

export const actions: Actions = {
	// Every write but the files is an operation (operations spec §Transports):
	// the checks, transaction and audit event are the ones an agent's MCP call
	// runs. No `isPublished` on `saveMeta`: publication is `setStatus`'s
	// business, and it already records document.published.
	saveMeta: formAction(updateDocumentOp, {
		read: (form, event) => ({
			id: event.params.id,
			expectedUpdatedAt: form.get('expectedUpdatedAt'),
			slug: form.get('slug'),
			categoryId: form.get('categoryId'),
			tier: form.get('tier'),
			position: Number(form.get('position') ?? 0),
			groupIds: form.getAll('groupIds').map(String).filter(Boolean)
		}),
		fallbackField: 'slug'
	}),

	saveTranslations: formAction(setDocumentTranslations, {
		read: (form, event) => ({
			id: event.params.id,
			expectedUpdatedAt: form.get('expectedUpdatedAt'),
			translations: translationsFromForm(form, getConfig().locales, ['title', 'summary'])
		}),
		fallbackField: 'title'
	}),

	setStatus: formAction(setDocumentStatus, {
		read: (form, event) => ({
			id: event.params.id,
			expectedUpdatedAt: form.get('expectedUpdatedAt'),
			status: form.get('status')
		}),
		fallbackField: 'status'
	}),

	// Hand-written, because it must read multipart; everything after the read is
	// the operation an agent's upload runs, with the bytes as base64 (operations
	// spec §Transports). The notices stay what they always were: `readUpload`
	// words the type and size, and the operation's refusal of the bytes is
	// mapped back to the `file` field the pane renders.
	uploadFile: async (event) => {
		const form = await event.request.formData();
		const locale = String(form.get('locale'));
		if (!getConfig().locales.includes(locale))
			return fail<AdminActionFailure>(400, { field: 'locale' });

		const rejected = (message: string) =>
			// Carries the locale so the notice renders in the pane the operator
			// uploaded from. Every pane is mounted now, so an unscoped notice
			// appears once per locale.
			fail<AdminActionFailure>(400, { field: 'file', locale, message });

		let upload;
		try {
			upload = await readUpload(form, 'file', {
				maxBytes: getConfig().maxUploadBytes,
				allowedTypes: ALLOWED_UPLOAD_TYPES
			});
		} catch (cause) {
			if (cause instanceof UploadRejected) return rejected(cause.message);
			throw cause;
		}

		try {
			await runOperation(
				uploadDocumentFile,
				{ staffId: event.locals.staff!.id, via: { kind: 'console' } },
				{
					documentId: event.params.id,
					locale,
					filename: upload.filename,
					contentBase64: Buffer.from(upload.bytes).toString('base64'),
					validFrom: optionalDate(form.get('validFrom')),
					validUntil: optionalDate(form.get('validUntil'))
				},
				{ locale: event.locals.locale, ip: clientIp(event) ?? undefined }
			);
		} catch (cause) {
			// Any refusal of the input renders in the pane the person uploaded
			// from: a filename too long or a date that is not one has no field
			// of its own in the form.
			if (cause instanceof OpError && cause.code === 'invalid') {
				return rejected(cause.detail ?? '');
			}
			return formFailure(cause, 'file');
		}

		return { saved: true };
	},

	deleteFile: formAction(deleteDocumentFileOp, {
		// Validated by the operation: an id that is not a uuid is a 400 on
		// `fileId`, as it was, rather than a cast error from Postgres.
		read: (form, event) => ({ documentId: event.params.id, fileId: form.get('fileId') }),
		// A second submit of the same form (a double click, another tab) finds
		// the file gone; that is the outcome the person asked for.
		onNotFound: () => {},
		fallbackField: 'fileId'
	}),

	// The ladder `DOC-TAKEDOWN-IS-DELETE` put on this screen is the operation's
	// precondition, so the one screen this is reachable from is not the only
	// thing standing in front of it. The answers stay what they were: a
	// refusal is the page's 409, not a form message.
	remove: formAction(deleteDocumentOp, {
		read: (_form, event) => ({ id: event.params.id }),
		onSuccess: (_result, event) =>
			redirect(303, localizePath('/admin/documents', event.locals.locale)),
		onFailure: (cause) => {
			if (cause.code === 'precondition') error(409, 'Unpublish this document before deleting it.');
			if (cause.code === 'not_found') error(404, 'No such document.');
		},
		fallbackField: 'slug'
	})
};
