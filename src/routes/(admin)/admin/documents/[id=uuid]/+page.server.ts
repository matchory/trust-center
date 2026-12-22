import { error, fail, redirect } from '@sveltejs/kit';
import { documentShownIn } from '#lib/admin/documents.ts';
import { nameOf, namesFrom } from '#lib/admin/names.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { documentGroupIds, listGroups } from '#lib/server/access/groups.ts';
import { documentGrantCount } from '#lib/server/access/grants.ts';
import type { AdminActionFailure } from '#lib/server/admin/actions.ts';
import { queryEvents } from '#lib/server/audit/index.ts';
import { auditHistory } from '#lib/server/audit/subject-names.ts';
import { getConfig } from '#lib/server/config/index.ts';
import {
	getDocumentForAdmin,
	HOME_DOCUMENTS,
	listCategories,
	listDocumentsForAdmin
} from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import {
	formAction,
	formFailure,
	runConsoleOperation,
	saveAction,
	translationFailure,
	translationsFromForm,
	type SaveStep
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

	const [categories, groups, groupIds, liveGrantCount, events, documents] = await Promise.all([
		listCategories(db),
		listGroups(db),
		documentGroupIds(db, params.id),
		// The take-down warning's count. §4-live, so an inert grant's holder
		// counts: they were invited to this document and would lose it.
		documentGrantCount(db, params.id),
		queryEvents(db, { subjectType: 'document', subjectId: params.id, limit: 5 }),
		listDocumentsForAdmin(db)
	]);

	const { baseUrl, locales, defaultLocale } = getConfig();
	const category = categories.find((row) => row.id === doc.categoryId);
	const shownIn = documentShownIn(
		doc.translations.map((translation) => translation.locale),
		Object.keys(category?.names ?? {}),
		locales,
		defaultLocale
	);
	// A document's row on the documents page carries `id="document-{slug}"`;
	// the link is offered only where the reader of this console's language
	// finds that row.
	const portalPath = `${localizePath('/documents', locals.locale)}#document-${doc.slug}`;
	const pinned = documents
		.filter((row) => row.pinPosition !== null)
		.sort((a, b) => a.pinPosition! - b.pinPosition!);

	return {
		maxUploadMb: Math.floor(getConfig().maxUploadBytes / (1024 * 1024)),
		maxPdfPages: getConfig().maxPdfPages,
		document: doc,
		breadcrumb:
			nameOf(namesFrom(doc.translations, 'title'), locals.locale, defaultLocale) ?? doc.slug,
		categories,
		groups,
		groupIds,
		liveGrantCount,
		shownIn,
		// The place on the home page, from 1, or null when it is not pinned.
		homePlace: doc.pinPosition === null ? null : pinned.findIndex((row) => row.id === doc.id) + 1,
		homeMax: HOME_DOCUMENTS,
		/**
		 * Projected by `auditHistory`, so no `ip` or `ua` reaches the browser.
		 * `subjectType: 'document'`, so file uploads and deletions are not here:
		 * those are recorded against `document_file`, and the file list says
		 * what files exist.
		 */
		history: await auditHistory(db, events),
		portalHref: doc.status === 'published' && shownIn.includes(locals.locale) ? portalPath : null,
		address: new URL(portalPath, baseUrl).href
	};
};

function optionalDate(value: FormDataEntryValue | null): string | null {
	return String(value ?? '').trim() || null;
}

/** The inputs `documents.update` owns; any other changed name is a translation. */
const META_FIELDS = ['slug', 'categoryId', 'tier', 'groupIds'];

// Every write is an operation (operations spec §Transports): the checks,
// transaction and audit event are the ones an agent's MCP call runs.
export const actions: Actions = {
	// The editor's one save (spec "One save, many operations"): the settings and
	// the texts, each only if the save bar says it changed, in one transaction.
	// Without JavaScript the bar sends no `_changed` and nothing can tell what
	// changed, so both run. Files and the status are not part of it (spec "What
	// the save bar does not cover"): they are their own actions below.
	save: saveAction({
		steps: async (form, event) => {
			const id = event.params.id!;
			const changed = form.getAll('_changed').map(String);
			const all = changed.length === 0;
			const steps: SaveStep[] = [];

			if (all || changed.some((name) => META_FIELDS.includes(name))) {
				steps.push({
					op: updateDocumentOp,
					input: () => ({
						id,
						expectedUpdatedAt: form.get('expectedUpdatedAt'),
						slug: form.get('slug'),
						categoryId: form.get('categoryId'),
						tier: form.get('tier'),
						groupIds: form.getAll('groupIds').map(String).filter(Boolean)
					})
				});
			}

			if (all || changed.some((name) => !META_FIELDS.includes(name))) {
				steps.push({
					op: setDocumentTranslations,
					// A first step moved the version, so this one expects the new one.
					input: (previous) => ({
						id,
						expectedUpdatedAt:
							(previous as { updatedAt: string } | null)?.updatedAt ??
							form.get('expectedUpdatedAt'),
						translations: translationsFromForm(form, getConfig().locales, ['title', 'summary'])
					})
				});
			}
			return steps;
		},
		onFailure: translationFailure,
		fallbackField: 'slug'
	}),

	// The rail's publish or take-down. Taking down is archiving, as it always
	// was here: reversible, and the files and history stay. The version is the
	// page's, so a publish over a change the page has not shown is refused as
	// stale rather than put live unseen.
	setPublished: formAction(setDocumentStatus, {
		read: (form, event) => ({
			id: event.params.id,
			expectedUpdatedAt: form.get('expectedUpdatedAt'),
			status: form.get('published') === 'true' ? 'published' : 'archived'
		}),
		fallbackField: 'status'
	}),

	// Hand-written, because it must read multipart; everything after the read is
	// the operation an agent's upload runs, with the bytes as base64 (operations
	// spec §Transports). A refusal is a reason the page words, not the English
	// sentence an agent gets, on the `file` field the pane renders.
	uploadFile: async (event) => {
		const form = await readForm(event.request);
		const locale = String(form.get('locale'));
		if (!getConfig().locales.includes(locale))
			return fail<AdminActionFailure>(400, { field: 'locale' });

		const rejected = (message: UploadReason | 'filename' | 'dates') =>
			// Carries the locale so the notice renders in the pane the operator
			// uploaded from. Every pane is mounted, so an unscoped notice
			// appears once per locale.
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
				validFrom: optionalDate(form.get('validFrom')),
				validUntil: optionalDate(form.get('validUntil'))
			});
		} catch (cause) {
			// Any refusal of the input renders in the pane the person uploaded
			// from: a filename too long or a date that is not one has no field
			// of its own in the form. The type and size were judged above, so the
			// bytes were refused for their pages, or could not be read.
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
	// thing standing in front of it. Either way the operator lands on the list:
	// a second click, or a tab left open after somebody else deleted the
	// document, records nothing.
	remove: formAction(deleteDocumentOp, {
		read: (_form, event) => ({ id: event.params.id }),
		onSuccess: (_result, event) =>
			redirect(303, localizePath('/admin/documents', event.locals.locale)),
		onNotFound: (event) => redirect(303, localizePath('/admin/documents', event.locals.locale)),
		onFailure: (cause) => {
			if (cause.code === 'precondition') error(409, 'Unpublish this document before deleting it.');
		},
		fallbackField: 'slug'
	})
};
