import { getConfig } from '#lib/server/config/index.ts';
import { getDb } from '#lib/server/db/instance.ts';
import { listTemplates } from '#lib/server/nda/templates.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async () => ({
	templates: await listTemplates(getDb(), getConfig().locales)
});
