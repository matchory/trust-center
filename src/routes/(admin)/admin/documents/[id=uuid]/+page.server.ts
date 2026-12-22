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
import {
	formAction,
	formFailure,
	runConsoleOperation,
	translationsFromForm
} from '#lib/server/ops/adapters/form.ts';
import {
	deleteDocumentFileOp,
	deleteDocumentOp,
	setDocumentStatus,
	setDocumentTranslations,
	updateDocumentOp,
	uploadDocumentFile
} from '#lib/server/ops/content/documents.ts';
import { OpError } from '#lib/server/ops/errors.ts';
import { readUpload, UploadRejected } from '#lib/server/upload.ts';
import { readForm } from '#lib/server/http/read-form.ts';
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
		history: await auditHistory(db, events)
	};
};

function optionalDate(value: FormDataEntryValue | null): string | null {
	return String(value ?? '').trim() || null;
}

export const actions: Actions = {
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

	uploadFile: async (event) => {
		const form = await readForm(event.request);
		const locale = String(form.get('locale'));
		if (!getConfig().locales.includes(locale))
			return fail<AdminActionFailure>(400, { field: 'locale' });

		const rejected = (message: string) =>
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
			await runConsoleOperation(event, uploadDocumentFile, {
				documentId: event.params.id,
				locale,
				filename: upload.filename,
				contentBase64: Buffer.from(upload.bytes).toString('base64'),
				validFrom: optionalDate(form.get('validFrom')),
				validUntil: optionalDate(form.get('validUntil'))
			});
		} catch (cause) {
			if (cause instanceof OpError && cause.code === 'invalid') {
				return rejected(cause.detail ?? '');
			}
			return formFailure(cause, 'file');
		}

		return { saved: true };
	},

	deleteFile: formAction(deleteDocumentFileOp, {
		read: (form, event) => ({ documentId: event.params.id, fileId: form.get('fileId') }),
		onNotFound: () => {},
		fallbackField: 'fileId'
	}),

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
