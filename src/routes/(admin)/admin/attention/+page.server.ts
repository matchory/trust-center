import { getConfig } from '#lib/server/config/index.ts';
import { expiringItemPath, listExpiringContent } from '#lib/server/content/expiry.ts';
import { dueReviewPath, listDueReviews } from '#lib/server/content/reviews.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async () => {
	const { locales, defaultLocale } = getConfig();
	const db = getDb();
	const [items, reviews] = await Promise.all([
		listExpiringContent(db, { locales, defaultLocale }),
		listDueReviews(db, { defaultLocale })
	]);
	return {
		items: items.map((item) => ({ ...item, id: item.subjectId, path: expiringItemPath(item) })),
		reviews: reviews.map((item) => ({ ...item, id: item.subjectId, path: dueReviewPath(item) }))
	};
};
