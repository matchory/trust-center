import { parseContentSegment } from '#lib/admin-types.ts';
import { listCertificationsForAdmin } from '#lib/server/content/certifications.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { formAction, reorderOptions } from '#lib/server/ops/adapters/form.ts';
import { reorderCertificationsOp } from '#lib/server/ops/content/certifications.ts';
import type { Actions, PageServerLoad } from './$types';

export const load: PageServerLoad = async ({ url }) => ({
	segment: parseContentSegment(url.searchParams.get('segment')),
	certifications: (await listCertificationsForAdmin(getDb())).map((row) => ({
		id: row.id,
		slug: row.slug,
		framework: row.framework,
		issuer: row.issuer,
		validFrom: row.validFrom,
		validUntil: row.validUntil,
		published: row.published,
		scopeLocales: row.translations.map((translation) => translation.locale)
	}))
});

export const actions: Actions = {
	reorder: formAction(reorderCertificationsOp, reorderOptions())
};
