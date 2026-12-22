import { parseContentSegment } from '#lib/admin-types.ts';
import { nameOf, namesFrom } from '#lib/admin/names.ts';
import { getConfig } from '#lib/server/config/index.ts';
import { listDocumentsForAdmin } from '#lib/server/content/documents.ts';
import { listPostureForAdmin } from '#lib/server/content/posture.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { formAction, staleOrder } from '#lib/server/ops/adapters/form.ts';
import { reorderPostureOp } from '#lib/server/ops/content/posture.ts';
import type { Actions, PageServerLoad } from './$types';

// In the order `posture.reorder` writes and the home page shows, so what a
// person drags is the order a visitor reads.
export const load: PageServerLoad = async ({ url, locals }) => {
	const db = getDb();
	const [statements, documents] = await Promise.all([
		listPostureForAdmin(db),
		listDocumentsForAdmin(db)
	]);
	const { defaultLocale } = getConfig();

	return {
		segment: parseContentSegment(url.searchParams.get('segment')),
		statements: statements.map((row) => ({
			id: row.id,
			slug: row.slug,
			label: nameOf(namesFrom(row.translations, 'label'), locals.locale, defaultLocale),
			status: row.status,
			linkKind: row.linkKind,
			linkDocumentId: row.linkDocumentId,
			linkSection: row.linkSection,
			linkUrl: row.linkUrl,
			published: row.published,
			textLocales: row.translations.map((translation) => translation.locale)
		})),
		// Only to name a linked document in the list; the editor loads its own.
		documentTitles: Object.fromEntries(documents.map((doc) => [doc.id, doc.titles]))
	};
};

export const actions: Actions = {
	// The console posts both sections as they stand and as the page loaded
	// them (`expectedOrder`): a move somebody else made since is refused as
	// stale rather than overwritten.
	reorder: formAction(reorderPostureOp, {
		read: (form) => ({
			shown: form.getAll('shown').map(String),
			hidden: form.getAll('hidden').map(String),
			// Both sections as the page loaded them; absent only from a hand-made post.
			...(form.has('expectedOrder.shown') || form.has('expectedOrder.hidden')
				? {
						expectedOrder: {
							shown: form.getAll('expectedOrder.shown').map(String),
							hidden: form.getAll('expectedOrder.hidden').map(String)
						}
					}
				: {})
		}),
		onFailure: staleOrder('shown'),
		fallbackField: 'shown'
	})
};
