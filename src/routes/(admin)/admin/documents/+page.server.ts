import { listCategories, listDocumentsForAdmin } from '#lib/server/content/documents.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async () => {
	const db = getDb();
	const [documents, categories] = await Promise.all([
		listDocumentsForAdmin(db),
		listCategories(db)
	]);
	return { documents, categories };
};
