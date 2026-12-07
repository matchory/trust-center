import { listDocumentsForAdmin } from '#lib/server/content/documents.ts';
import { listPostureForAdmin } from '#lib/server/content/posture.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async () => {
	const db = getDb();
	const [statements, documents] = await Promise.all([
		listPostureForAdmin(db),
		listDocumentsForAdmin(db)
	]);

	return {
		statements,
		// Only to name a linked document in the list; the editor loads its own.
		documentTitles: Object.fromEntries(documents.map((doc) => [doc.id, doc.titles]))
	};
};
