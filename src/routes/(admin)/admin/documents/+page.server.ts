import { nameOf } from '#lib/admin/names.ts';
import { parseDocumentSegment } from '#lib/admin-types.ts';
import { getConfig } from '#lib/server/config/index.ts';
import {
	HOME_DOCUMENTS,
	listCategories,
	listDocumentsForAdmin
} from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { formAction, reorderOptions, staleOrder } from '#lib/server/ops/adapters/form.ts';
import { pinDocumentsOp, reorderDocumentsOp } from '#lib/server/ops/content/documents.ts';
import { ORDER_LIST_MAX } from '#lib/server/ops/content/shared.ts';
import type { Actions, PageServerLoad } from './$types';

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
		orderMax: ORDER_LIST_MAX,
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
	reorder: formAction(reorderDocumentsOp, reorderOptions('categoryId')),

	// A shorter pin list is not refused, it unpins the rest: `expectedOrder` stops a stale tab doing
	// that.
	pin: formAction(pinDocumentsOp, {
		read: (form) => ({
			pinned: form.getAll('id').map(String),
			expectedOrder: form.getAll('expectedOrder').map(String)
		}),
		onFailure: staleOrder('pinned'),
		fallbackField: 'pinned'
	})
};
