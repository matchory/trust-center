import { listUpdatesForAdmin } from '#lib/server/content/updates.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async () => ({ posts: await listUpdatesForAdmin(getDb()) });
