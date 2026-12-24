import { getConfig } from '#lib/server/config/index.ts';
import { expiringItemPath, listExpiringContent } from '#lib/server/content/expiry.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async () => {
	const { locales, defaultLocale } = getConfig();
	const items = await listExpiringContent(getDb(), { locales, defaultLocale });
	return {
		items: items.map((item) => ({ ...item, id: item.subjectId, path: expiringItemPath(item) }))
	};
};
