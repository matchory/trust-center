import { coversPublicSuffix } from '#lib/server/access/public-suffix.ts';
import { listRules } from '#lib/server/access/rules.ts';
import { getDb } from '#lib/server/db/instance.ts';
import type { PageServerLoad } from './$types';

export const load: PageServerLoad = async () => ({
	rules: (await listRules(getDb())).map((rule) => ({
		...rule,
		coversPublicSuffix: coversPublicSuffix(rule.pattern)
	}))
});
