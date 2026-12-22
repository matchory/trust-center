import { parseContentSegment } from '#lib/admin-types.ts';
import { listCertificationsForAdmin } from '#lib/server/content/certifications.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { formAction, expectedOrderFrom, staleOrder } from '#lib/server/ops/adapters/form.ts';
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
	// The console posts the order it shows and the order it loaded
	// (`expectedOrder`): a move somebody else made since is refused as stale
	// rather than overwritten, and a row added or deleted since makes the ids
	// disagree with the list, which the operation refuses as a precondition.
	reorder: formAction(reorderCertificationsOp, {
		read: (form) => ({
			ids: form.getAll('id').map(String),
			expectedOrder: expectedOrderFrom(form)
		}),
		onFailure: staleOrder('ids'),
		fallbackField: 'ids'
	})
};
