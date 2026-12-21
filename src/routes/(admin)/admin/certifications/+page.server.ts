import { parseContentSegment } from '#lib/admin-types.ts';
import { listCertificationsForAdmin } from '#lib/server/content/certifications.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { formAction } from '#lib/server/ops/adapters/form.ts';
import { reorderCertificationsOp } from '#lib/server/ops/content/certifications.ts';
import type { Actions, PageServerLoad } from './$types';

// In the order `certifications.reorder` writes and the home page shows, so
// what a person drags is the order a visitor reads.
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
	// The console posts the order it shows and no `expectedOrder`: a
	// certification added or deleted since the page loaded makes the ids
	// disagree with the list, which the operation refuses as a precondition.
	reorder: formAction(reorderCertificationsOp, {
		read: (form) => ({ ids: form.getAll('id').map(String) }),
		fallbackField: 'ids'
	})
};
