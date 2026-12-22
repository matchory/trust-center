import { nameOf } from '#lib/admin/names.ts';
import { parseDocumentSegment } from '#lib/admin-types.ts';
import { getConfig } from '#lib/server/config/index.ts';
import {
	HOME_DOCUMENTS,
	listCategories,
	listDocumentsForAdmin
} from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { formAction, expectedOrderFrom, staleOrder } from '#lib/server/ops/adapters/form.ts';
import { pinDocumentsOp, reorderDocumentsOp } from '#lib/server/ops/content/documents.ts';
import type { Actions, PageServerLoad } from './$types';

// The home page's pins first, then one section per category in the
// categories' order, each with its documents in theirs: the order
// `documents.reorder` writes is the documents page's, so what a person drags
// is what a visitor reads.
export const load: PageServerLoad = async ({ locals, url }) => {
	const db = getDb();
	const [documents, categories] = await Promise.all([
		listDocumentsForAdmin(db),
		listCategories(db)
	]);
	const { defaultLocale } = getConfig();

	const rows = documents.map((doc) => ({
		id: doc.id,
		slug: doc.slug,
		title: nameOf(doc.titles, locals.locale, defaultLocale),
		titleLocales: Object.keys(doc.titles),
		categoryId: doc.categoryId,
		tier: doc.tier,
		status: doc.status,
		pinPosition: doc.pinPosition
	}));

	return {
		segment: parseDocumentSegment(url.searchParams.get('segment')),
		homeMax: HOME_DOCUMENTS,
		pinned: rows
			.filter((row) => row.pinPosition !== null)
			.sort((a, b) => a.pinPosition! - b.pinPosition!),
		categories: categories.map((category) => ({
			id: category.id,
			name: nameOf(category.names, locals.locale, defaultLocale) ?? category.slug,
			nameLocales: Object.keys(category.names),
			documents: rows.filter((row) => row.categoryId === category.id)
		}))
	};
};

export const actions: Actions = {
	// The console posts the order it shows and the order it loaded
	// (`expectedOrder`): a move somebody else made since is refused as stale
	// rather than overwritten, and a row added or deleted since makes the ids
	// disagree with the list, which the operation refuses as a precondition.
	reorder: formAction(reorderDocumentsOp, {
		read: (form) => ({
			categoryId: form.get('categoryId'),
			ids: form.getAll('id').map(String),
			expectedOrder: expectedOrderFrom(form)
		}),
		onFailure: staleOrder('ids'),
		fallbackField: 'ids'
	}),

	// The pinned list as the page shows it after a pin, an unpin or a move
	// among the pins, with the pins the page loaded as `expectedOrder`: unlike
	// a category's order, a pin list that names fewer documents is not
	// refused (it unpins the rest), so a tab left open after somebody else
	// pinned would otherwise unpin theirs without a word.
	pin: formAction(pinDocumentsOp, {
		read: (form) => ({
			pinned: form.getAll('id').map(String),
			expectedOrder: form.getAll('expectedOrder').map(String)
		}),
		fallbackField: 'pinned'
	})
};
