import { groupByKey } from '../collections';
import { grantIsLive } from './grant-state';
import { agreementsAsked, grantCoverage } from './coverage';
import { listTemplates } from '../nda/templates';
import type { Db } from '../db';

export interface BlockedAgreement {
	id: string;
	slug: string;
	names: Record<string, string>;
	locales: string[];
}

/** Pass the currently enabled `locales`: adding one can block a grant that was fine when decided. */
export async function blockedGrants(
	db: Db,
	locales: readonly string[],
	now = new Date()
): Promise<Map<string, BlockedAgreement[]>> {
	const [grants, templates] = await Promise.all([
		grantCoverage(db, grantIsLive(now)),
		listTemplates(db, locales)
	]);
	const requirements = [...grants].flatMap(([grantId, grant]) =>
		agreementsAsked(grant).map((templateId) => ({ grantId, templateId }))
	);

	const blockedById = new Map(
		templates
			.filter((row) => row.effectiveVersionNumber === null)
			.map((row) => [
				row.id,
				{ id: row.id, names: row.names, slug: row.slug, locales: row.blockedLocales }
			])
	);

	if (blockedById.size === 0) return new Map();

	return groupByKey(
		requirements.flatMap((row) => {
			const template = blockedById.get(row.templateId);
			return template ? [{ grantId: row.grantId, ...template }] : [];
		}),
		(row) => row.grantId
	);
}
