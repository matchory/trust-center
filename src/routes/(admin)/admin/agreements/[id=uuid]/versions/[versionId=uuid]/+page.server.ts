import { error, fail } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { type AdminActionFailure } from '#lib/server/admin/actions.ts';
import { queryEvents } from '#lib/server/audit/index.ts';
import { auditHistory } from '#lib/server/audit/subject-names.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { ndaTemplateBody, ndaTemplateVersion } from '#lib/server/db/schema/index.ts';
import { IMPORT_TYPES, importAgreementBody } from '#lib/server/nda/import/index.ts';
import { PdfHasNoText } from '#lib/server/nda/import/pdf.ts';
import { getTemplate } from '#lib/server/nda/templates.ts';
import { formAction } from '#lib/server/ops/adapters/form.ts';
import {
	publishAgreementVersion,
	retireAgreementVersion,
	setAgreementBody
} from '#lib/server/ops/content/agreements.ts';
import type { OpError } from '#lib/server/ops/errors.ts';
import { pdfInflatedMax } from '#lib/server/pdf/inflation.ts';
import {
	assertPdfjsWithinBounds,
	readPdfPageCount,
	readUpload,
	UploadRejected
} from '#lib/server/upload.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import type { Actions, PageServerLoad } from './$types';
import { nameOf } from '#lib/admin/names.ts';
import { m } from '#lib/paraglide/messages.js';

export const load: PageServerLoad = async ({ params, locals }) => {
	const db = getDb();
	const [template, rows, events] = await Promise.all([
		getTemplate(db, params.id, getConfig().locales),
		db.select().from(ndaTemplateBody).where(eq(ndaTemplateBody.versionId, params.versionId)),
		queryEvents(db, {
			subjectType: 'nda_template_version',
			subjectId: params.versionId,
			limit: 5
		})
	]);
	if (!template) error(404, 'Agreement not found');

	const version = template.versions.find((entry) => entry.id === params.versionId);
	if (!version) error(404, 'Version not found');

	// The saved text only: the preview is parsed in the page from what is in
	// the editor, by the same `parseAgreementBody` the save runs and the same
	// renderer a requester gets, so what is typed is what is previewed.
	const bodies = Object.fromEntries(rows.map((row) => [row.locale, row.bodyMd]));

	// Its parent is the agreement, not the section, so the trail names it as a
	// link between the two (AdminTopBar).
	const breadcrumb = [
		{
			label: nameOf(template.names, locals.locale, getConfig().defaultLocale) ?? template.slug,
			path: `/admin/agreements/${template.id}`
		},
		{ label: m.admin_agreement_version_heading({ version: version.version }) }
	];

	return {
		template,
		version,
		bodies,
		locales: getConfig().locales,
		breadcrumb,
		maxUploadMb: Math.floor(getConfig().maxUploadBytes / (1024 * 1024)),
		maxPdfPages: getConfig().maxPdfPages,
		// Projected by `auditHistory`, so no `ip` or `ua` reaches the browser.
		history: await auditHistory(db, events)
	};
};

/**
 * The version page's refusals as it has always read them: the reason in
 * `message` (`immutable`, `incomplete`, a node type), where the default
 * mapping says only `precondition`. The node type is the one `invalid` the
 * page names, with a text past `AGREEMENT_BODY_MAX`, which the input's schema
 * refuses on `bodies.<locale>` and the page shows under the body as
 * `too-long`; any other is the default mapping's.
 */
function asTheVersionPageReadsIt(cause: OpError) {
	if (!cause.field) return;
	const [field, locale] = cause.field.split('.');
	if (cause.code === 'invalid' && cause.reason === 'too_long' && field === 'bodies' && locale) {
		return fail<AdminActionFailure>(400, { field: 'body', locale, message: 'too-long' });
	}
	// An emptied text has a reason of its own; the default mapping carries it.
	if (cause.reason === 'not_removable') return;
	if (cause.code === 'precondition' || (cause.code === 'invalid' && cause.field === 'body')) {
		return fail<AdminActionFailure>(cause.code === 'invalid' ? 400 : 409, {
			field: cause.field,
			// The language whose text holds the element, so the page says it in
			// that language's tab.
			...(cause.locale !== undefined && { locale: cause.locale }),
			message: cause.detail
		});
	}
}

// Every write is an operation (operations spec §Transports): the checks,
// transaction and audit event are the ones an agent's MCP call runs. `import`
// writes nothing, so it stays the route's own.
export const actions: Actions = {
	// The save bar's save writes a draft's text (spec "What the save bar does
	// not cover"). The page offers no editor for a published version, since
	// requesters are asked to sign it: a change is a new version, published
	// with its own confirmation. The operation still takes one until somebody
	// accepts it, as it does from an agent whose person confirms.
	save: formAction(setAgreementBody, {
		read: (form, event) => {
			// The editor posts a field per language; a submission with none is not
			// this page's form (a published version's page has no save at all).
			const { locales } = getConfig();
			if (!locales.some((locale) => form.has(`body.${locale}`))) error(400, 'No text submitted');
			return {
				versionId: event.params.versionId,
				expectedUpdatedAt: form.get('expectedUpdatedAt'),
				bodies: Object.fromEntries(
					// One the form did not post is left out: sent empty, it would be
					// refused as a stored text somebody cleared.
					locales
						.filter((locale) => form.has(`body.${locale}`))
						.map((locale) => [locale, String(form.get(`body.${locale}`))])
				)
			};
		},
		onFailure: asTheVersionPageReadsIt,
		fallbackField: 'body'
	}),

	/**
	 * §5.5: extract and hand back, never write. `?/save` stays the only
	 * writer, which is what keeps this phase from minting an audit action name
	 * for a step whose whole purpose is to be reviewed before it counts (P3.22)
	 * — and names are permanent once written.
	 */
	import: async (event) => {
		const db = getDb();
		const form = await readForm(event.request);
		const locale = String(form.get('locale') ?? '');

		if (!getConfig().locales.includes(locale)) {
			return fail<AdminActionFailure>(400, { field: 'import', message: 'locale' });
		}

		// Only a draft's text is written here, so offering to replace a published
		// one would be offering something the save would then refuse.
		const [version] = await db
			.select({ effectiveFrom: ndaTemplateVersion.effectiveFrom })
			.from(ndaTemplateVersion)
			.where(eq(ndaTemplateVersion.id, event.params.versionId))
			.limit(1);

		if (version?.effectiveFrom) {
			return fail<AdminActionFailure>(409, { field: 'import', locale, message: 'published' });
		}

		// Why a file is refused, as a reason the page words for itself rather
		// than `UploadRejected`'s English sentence: what was wrong with the file
		// is the person's to fix, and the limits are the deployment's.
		const file = form.get('file');
		if (!(file instanceof File) || file.size === 0) {
			return fail<AdminActionFailure>(400, { field: 'import', locale, message: 'no-file' });
		}
		if (file.size > getConfig().maxUploadBytes) {
			return fail<AdminActionFailure>(400, { field: 'import', locale, message: 'too-large' });
		}
		if (!(IMPORT_TYPES as readonly string[]).includes(file.type)) {
			return fail<AdminActionFailure>(400, { field: 'import', locale, message: 'type' });
		}

		try {
			const upload = await readUpload(form, 'file', {
				maxBytes: getConfig().maxUploadBytes,
				allowedTypes: IMPORT_TYPES
			});

			// The same bound the documents route applies, for the same reason:
			// parsing a thousand-page PDF is what the page cap limits, and this
			// is the second route that reads one.
			if (upload.contentType === 'application/pdf') {
				const bound = pdfInflatedMax(getConfig().maxUploadBytes);
				// Counted without a cap and compared here, so a PDF over it is told
				// so rather than that it could not be read. The load is bounded by
				// its inflated size either way.
				const pages = await readPdfPageCount(upload.bytes, Number.MAX_SAFE_INTEGER, bound);
				if (pages > getConfig().maxPdfPages) {
					return fail<AdminActionFailure>(400, { field: 'import', locale, message: 'pages' });
				}
				// pdfjs reads it next, for the text.
				await assertPdfjsWithinBounds(upload.bytes, bound);
			}

			const imported = await importAgreementBody(upload);
			return { imported: { locale, ...imported } };
		} catch (cause) {
			if (cause instanceof PdfHasNoText) {
				return fail<AdminActionFailure>(400, { field: 'import', locale, message: 'no-text' });
			}
			// Past the checks above, a refusal is a file that cannot be read: a
			// damaged PDF or DOCX, or one too large once unpacked.
			if (cause instanceof UploadRejected) {
				return fail<AdminActionFailure>(400, { field: 'import', locale, message: 'unreadable' });
			}
			throw cause;
		}
	},

	// The version the page loaded, as the body's save sends it: publishing or
	// retiring a version somebody changed since is refused as stale. A form
	// without the field (an older tab) runs unchecked, as it always has.
	publish: formAction(publishAgreementVersion, {
		read: (form, event) => ({
			versionId: event.params.versionId,
			expectedUpdatedAt: form.get('expectedUpdatedAt') ?? undefined
		}),
		onFailure: asTheVersionPageReadsIt,
		fallbackField: 'publish'
	}),

	/**
	 * Sets `nda_template_version.retired_at`, the column `effectiveVersion` and
	 * the blocked-grant reading filter on. It is the only retirement there is:
	 * the agreement-level one set a column neither consulted, so it changed
	 * nothing about who was asked to accept the agreement, and it was removed.
	 */
	retire: formAction(retireAgreementVersion, {
		// The operation finds the agreement from the version; the route also
		// names one, and a version of another agreement is not on this page.
		read: async (form, event) => {
			const [version] = await getDb()
				.select({ id: ndaTemplateVersion.id })
				.from(ndaTemplateVersion)
				.where(
					and(
						eq(ndaTemplateVersion.id, event.params.versionId!),
						eq(ndaTemplateVersion.templateId, event.params.id!)
					)
				);
			if (!version) error(404, 'Version not found');
			return {
				versionId: event.params.versionId,
				expectedUpdatedAt: form.get('expectedUpdatedAt') ?? undefined
			};
		},
		onFailure: asTheVersionPageReadsIt,
		fallbackField: 'retire'
	})
};
