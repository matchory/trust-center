import { error, fail } from '@sveltejs/kit';
import { and, eq } from 'drizzle-orm';
import { type AdminActionFailure } from '#lib/server/admin/actions.ts';
import { parseAgreementBody } from '#lib/markdown/subset.ts';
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
	const template = await getTemplate(db, params.id, getConfig().locales);
	if (!template) error(404, 'Agreement not found');

	const version = template.versions.find((entry) => entry.id === params.versionId);
	if (!version) error(404, 'Version not found');

	const rows = await db
		.select()
		.from(ndaTemplateBody)
		.where(eq(ndaTemplateBody.versionId, params.versionId));

	const bodies = Object.fromEntries(
		rows.map((row) => [row.locale, { bodyMd: row.bodyMd, root: parseAgreementBody(row.bodyMd) }])
	);

	const breadcrumb = [
		{
			label: nameOf(template.names, locals.locale, getConfig().defaultLocale) ?? template.slug,
			path: `/admin/agreements/${template.id}`
		},
		{ label: m.admin_agreement_version_heading({ version: version.version }) }
	];

	return { template, version, bodies, locales: getConfig().locales, breadcrumb };
};

function asTheVersionPageReadsIt(cause: OpError) {
	if (!cause.field) return;
	const [field, locale] = cause.field.split('.');
	if (cause.code === 'invalid' && cause.reason === 'too_long' && field === 'bodies' && locale) {
		return fail<AdminActionFailure>(400, { field: 'body', locale, message: 'too-long' });
	}
	if (cause.code === 'precondition' || (cause.code === 'invalid' && cause.field === 'body')) {
		return fail<AdminActionFailure>(cause.code === 'invalid' ? 400 : 409, {
			field: cause.field,
			message: cause.detail
		});
	}
}

export const actions: Actions = {
	saveBody: formAction(setAgreementBody, {
		read: (form, event) => ({
			versionId: event.params.versionId,
			expectedUpdatedAt: form.get('expectedUpdatedAt'),
			bodies: Object.fromEntries(
				getConfig().locales.map((locale) => [locale, String(form.get(`body.${locale}`) ?? '')])
			)
		}),
		onFailure: asTheVersionPageReadsIt,
		fallbackField: 'body'
	}),

	import: async (event) => {
		const db = getDb();
		const form = await readForm(event.request);
		const locale = String(form.get('locale') ?? '');

		if (!getConfig().locales.includes(locale)) {
			return fail<AdminActionFailure>(400, { field: 'import', message: 'locale' });
		}

		const [version] = await db
			.select({ firstAcceptedAt: ndaTemplateVersion.firstAcceptedAt })
			.from(ndaTemplateVersion)
			.where(eq(ndaTemplateVersion.id, event.params.versionId))
			.limit(1);

		if (version?.firstAcceptedAt) {
			return fail<AdminActionFailure>(409, { field: 'import', message: 'immutable' });
		}

		try {
			const upload = await readUpload(form, 'file', {
				maxBytes: getConfig().maxUploadBytes,
				allowedTypes: IMPORT_TYPES
			});

			if (upload.contentType === 'application/pdf') {
				// Called for its page cap; the count itself is not stored.
				const bound = pdfInflatedMax(getConfig().maxUploadBytes);
				await readPdfPageCount(upload.bytes, getConfig().maxPdfPages, bound);
				await assertPdfjsWithinBounds(upload.bytes, bound);
			}

			const imported = await importAgreementBody(upload);
			return { imported: { locale, ...imported } };
		} catch (cause) {
			if (cause instanceof PdfHasNoText) {
				return fail<AdminActionFailure>(400, { field: 'import', message: 'no-text' });
			}
			if (cause instanceof UploadRejected) {
				return fail<AdminActionFailure>(400, { field: 'import', message: cause.message });
			}
			throw cause;
		}
	},

	publish: formAction(publishAgreementVersion, {
		read: (form, event) => ({
			versionId: event.params.versionId,
			expectedUpdatedAt: form.get('expectedUpdatedAt') ?? undefined
		}),
		onFailure: asTheVersionPageReadsIt,
		fallbackField: 'publish'
	}),

	retire: formAction(retireAgreementVersion, {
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
