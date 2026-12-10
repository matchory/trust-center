import { error, fail, redirect } from '@sveltejs/kit';
import { z } from 'zod';
import { localizePath } from '#lib/i18n/locale.ts';
import { documentGroupIds, listGroups } from '#lib/server/access/groups.ts';
import { documentGrantCount } from '#lib/server/access/grants.ts';
import type { AdminActionFailure } from '#lib/server/admin/actions.ts';
import { queryEvents, recordEvent } from '#lib/server/audit/index.ts';
import { auditHistory } from '#lib/server/audit/subject-names.ts';
import { getConfig } from '#lib/server/config/index.ts';
import {
	addDocumentFile,
	deleteDocumentFile,
	getDocumentForAdmin,
	listCategories
} from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { clientIp } from '#lib/server/http/client-ip.ts';
import { formAction, translationsFromForm } from '#lib/server/ops/adapters/form.ts';
import {
	deleteDocumentOp,
	setDocumentStatus,
	setDocumentTranslations,
	updateDocumentOp
} from '#lib/server/ops/content/documents.ts';
import { getStorage, newStorageKey } from '#lib/server/storage/index.ts';
import { readPdfPageCount, readUpload, UploadRejected } from '#lib/server/upload.ts';
import type { Actions, PageServerLoad } from './$types';

const ALLOWED_UPLOAD_TYPES = ['application/pdf'] as const;

export const load: PageServerLoad = async ({ params }) => {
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
		breadcrumb: doc.slug,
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

function optionalDate(value: FormDataEntryValue | null): Date | null {
	const text = String(value ?? '').trim();
	return text ? new Date(text) : null;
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

	uploadFile: async (event) => {
		const form = await event.request.formData();
		const locale = String(form.get('locale'));
		if (!getConfig().locales.includes(locale))
			return fail<AdminActionFailure>(400, { field: 'locale' });

		let upload;
		let pageCount: number;
		try {
			upload = await readUpload(form, 'file', {
				maxBytes: getConfig().maxUploadBytes,
				allowedTypes: ALLOWED_UPLOAD_TYPES
			});
			// Bytes are not what watermarking costs — see readPdfPageCount. Checked
			// here rather than at download time, so a file that would be expensive
			// to serve never reaches storage in the first place. The count it read
			// is kept: parsing the PDF is the cost, and the operator wants the
			// number on the file list.
			pageCount = await readPdfPageCount(upload.bytes, getConfig().maxPdfPages);
		} catch (cause) {
			// Carries the locale so the notice renders in the pane the operator
			// uploaded from. Every pane is mounted now, so an unscoped notice
			// appears once per locale.
			if (cause instanceof UploadRejected)
				return fail<AdminActionFailure>(400, { field: 'file', locale, message: cause.message });
			throw cause;
		}

		const stored = await getStorage().put(newStorageKey(), upload.bytes);
		const db = getDb();

		const fileId = await addDocumentFile(db, {
			documentId: event.params.id,
			locale,
			storageKey: stored.key,
			sha256: stored.sha256,
			sizeBytes: stored.size,
			filename: upload.filename,
			contentType: upload.contentType,
			pageCount,
			validFrom: optionalDate(form.get('validFrom')),
			validUntil: optionalDate(form.get('validUntil')),
			uploadedByStaffId: event.locals.staff!.id
		});

		await recordEvent(db, {
			action: 'document_file.uploaded',
			actor: { type: 'staff', id: event.locals.staff!.id },
			subjectType: 'document_file',
			subjectId: fileId,
			ip: clientIp(event) ?? undefined,
			meta: {
				documentId: event.params.id,
				locale,
				sha256: stored.sha256,
				filename: upload.filename
			}
		});

		return { saved: true };
	},

	deleteFile: async (event) => {
		const form = await event.request.formData();
		const fileId = z.string().uuid().safeParse(form.get('fileId'));
		// Validated rather than passed through: an id that is not a uuid reaches
		// Postgres as a cast error and 500s a page that should have said no.
		if (!fileId.success) return fail<AdminActionFailure>(400, { field: 'fileId' });

		await deleteDocumentFile(getDb(), {
			fileId: fileId.data,
			documentId: event.params.id,
			staffUserId: event.locals.staff!.id,
			ip: clientIp(event) ?? undefined,
			storage: getStorage()
		});

		return { saved: true };
	},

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
