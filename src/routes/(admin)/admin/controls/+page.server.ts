import { listControlGroups, listControlsForAdmin } from '#lib/server/content/controls.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async () => {
	const db = getDb();
	const [controls, groups] = await Promise.all([listControlsForAdmin(db), listControlGroups(db)]);
	return { controls, groups };
};
