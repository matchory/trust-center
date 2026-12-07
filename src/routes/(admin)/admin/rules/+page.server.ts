import { listRules } from '#lib/server/access/rules.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async () => ({ rules: await listRules(getDb()) });
