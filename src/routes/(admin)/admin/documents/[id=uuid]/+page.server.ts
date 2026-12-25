import { error, fail } from '@sveltejs/kit';
import { documentShownIn } from '#lib/admin/documents.ts';
import { nameOf, namesFrom } from '#lib/admin/names.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { documentGroupIds, listGroups } from '#lib/server/access/groups.ts';
import { documentGrantCount } from '#lib/server/access/coverage.ts';
import type { AdminActionFailure } from '#lib/server/admin/actions.ts';
import { subjectHistory } from '#lib/server/audit/subject-names.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDocumentForAdmin, listCategories } from '#lib/server/content/documents.ts';
import { listOwners } from '#lib/server/content/owners.ts';
import { getDb } from '#lib/server/db/instance.ts';
import {
	changedIn,
	formAction,
	formFailure,
	landOn,
	removeTranslationAction,
	runConsoleOperation,
	saveAction,
	textOrNull,
	translationFailure,
	translationsFromForm,
	versionAfter,
	type SaveStep,
	numberOrNull
} from '#lib/server/ops/adapters/form.ts';
import {
	deleteDocumentFileOp,
	deleteDocumentOp,
	markDocumentReviewed,
	deleteDocumentTranslationOp,
	setDocumentStatus,
	setDocumentTranslations,
	updateDocumentOp,
	uploadDocumentFile
} from '#lib/server/ops/content/documents.ts';
import { OpError } from '#lib/server/ops/errors.ts';
import { pdfInflatedMax } from '#lib/server/pdf/inflation.ts';
import {
	readPdfPageCount,
	readUpload,
	UploadRejected,
	type UploadReason
} from '#lib/server/upload.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import type { Actions, PageServerLoad } from './$types';

const ALLOWED_UPLOAD_TYPES = ['application/pdf'] as const;

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	const doc = await getDocumentForAdmin(db, params.id);
	if (!doc) error(404, 'Document not found');

	const [categories, groups, groupIds, owners, liveGrantCount, history] = await Promise.all([
		listCategories(db),
		listGroups(db),
		documentGroupIds(db, params.id),
		listOwners(db, doc.ownerStaffId, { contributors: false }),
		// Inert grants count too: their holders were invited to this document and would lose it.
		documentGrantCount(db, params.id),
		subjectHistory(db, 'document', params.id)
	]);

	const { baseUrl, locales, defaultLocale } = getConfig();
	const category = categories.find((row) => row.id === doc.categoryId);
	const shownIn = documentShownIn(
		doc.translations.map((translation) => translation.locale),
		Object.keys(category?.names ?? {}),
		locales,
		defaultLocale
	);
	const portalPath = `${localizePath('/documents', locals.locale)}#document-${doc.slug}`;

	return {
		maxUploadMb: Math.floor(getConfig().maxUploadBytes / (1024 * 1024)),
		maxPdfPages: getConfig().maxPdfPages,
		document: doc,
		breadcrumb:
			nameOf(namesFrom(doc.translations, 'title'), locals.locale, defaultLocale) ?? doc.slug,
		categories,
		groups,
		groupIds,
		owners,
		liveGrantCount,
		history,
		shownIn,
		portalHref: doc.status === 'published' && shownIn.includes(locals.locale) ? portalPath : null,
		address: new URL(portalPath, baseUrl).href
	};
};

const isMeta = (name: string) =>
	['slug', 'categoryId', 'tier', 'groupIds', 'ownerStaffId', 'reviewIntervalDays'].includes(name);

export const actions: Actions = {
	removeTranslation: removeTranslationAction(deleteDocumentTranslationOp),

	save: saveAction({
		steps: (form, event) => {
			const id = event.params.id!;
			const changed = changedIn(form);
			const steps: SaveStep[] = [];

			if (changed(isMeta)) {
				steps.push({
					op: updateDocumentOp,
					input: () => ({
						id,
						expectedUpdatedAt: form.get('expectedUpdatedAt'),
						slug: form.get('slug'),
						categoryId: form.get('categoryId'),
						tier: form.get('tier'),
						groupIds: form.getAll('groupIds').map(String).filter(Boolean),
						ownerStaffId: textOrNull(form.get('ownerStaffId')),
						reviewIntervalDays: numberOrNull(form.get('reviewIntervalDays'))
					})
				});
			}

			if (changed((name) => !isMeta(name))) {
				steps.push({
					op: setDocumentTranslations,
					input: (previous) => ({
						id,
						expectedUpdatedAt: versionAfter(previous, form),
						translations: translationsFromForm(form, getConfig().locales, ['title', 'summary'])
					})
				});
			}
			return steps;
		},
		onFailure: translationFailure,
		fallbackField: 'slug'
	}),

	setPublished: formAction(setDocumentStatus, {
		read: (form, event) => ({
			id: event.params.id,
			expectedUpdatedAt: form.get('expectedUpdatedAt'),
			status: form.get('published') === 'true' ? 'published' : 'archived'
		}),
		fallbackField: 'status'
	}),

	// Hand-written because it reads multipart; the write is the operation an agent's upload runs.
	uploadFile: async (event) => {
		const form = await readForm(event.request);
		const locale = String(form.get('locale'));
		if (!getConfig().locales.includes(locale))
			return fail<AdminActionFailure>(400, { field: 'locale' });

		const rejected = (message: UploadReason | 'filename' | 'dates') =>
			// Every pane is mounted, so without the locale the notice would appear in each.
			fail<AdminActionFailure>(400, { field: 'file', locale, message });

		let upload;
		try {
			upload = await readUpload(form, 'file', {
				maxBytes: getConfig().maxUploadBytes,
				allowedTypes: ALLOWED_UPLOAD_TYPES
			});
		} catch (cause) {
			if (cause instanceof UploadRejected) return rejected(cause.reason);
			throw cause;
		}

		try {
			await runConsoleOperation(event, uploadDocumentFile, {
				documentId: event.params.id,
				locale,
				filename: upload.filename,
				contentBase64: Buffer.from(upload.bytes).toString('base64'),
				validFrom: textOrNull(form.get('validFrom')),
				validUntil: textOrNull(form.get('validUntil'))
			});
		} catch (cause) {
			if (cause instanceof OpError && cause.code === 'invalid') {
				if (cause.field === 'filename') return rejected('filename');
				if (cause.field?.startsWith('valid')) return rejected('dates');
				const { maxPdfPages, maxUploadBytes } = getConfig();
				const readable = await readPdfPageCount(
					upload.bytes,
					Number.MAX_SAFE_INTEGER,
					pdfInflatedMax(maxUploadBytes)
				).catch(() => 0);
				return rejected(readable > maxPdfPages ? 'pages' : 'unreadable');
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

	markReviewed: formAction(markDocumentReviewed, {
		read: (form, event) => ({
			id: event.params.id,
			expectedUpdatedAt: form.get('expectedUpdatedAt')
		}),
		fallbackField: 'reviewed'
	}),

	remove: formAction(deleteDocumentOp, {
		read: (_form, event) => ({ id: event.params.id }),
		...landOn('/admin/documents'),
		onFailure: (cause) => {
			if (cause.code === 'precondition') error(409, 'Unpublish this document before deleting it.');
		},
		fallbackField: 'slug'
	})
};
