import { getDb } from '#lib/server/db/instance.ts';
import { listRequestersForAdmin } from '#lib/server/identity/requester.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async () => ({
	requesters: await listRequestersForAdmin(getDb())
});
