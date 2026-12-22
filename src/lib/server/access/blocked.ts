import { and, eq } from 'drizzle-orm';
import { groupByKey } from '../collections';
import { accessGrant, accessGrantNda } from '../db/schema';
import { grantIsLive } from './grants';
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
	const [requirements, templates] = await Promise.all([
		db
			.select({ grantId: accessGrantNda.grantId, templateId: accessGrantNda.ndaTemplateId })
			.from(accessGrantNda)
			.innerJoin(accessGrant, eq(accessGrant.id, accessGrantNda.grantId))
			.where(and(eq(accessGrantNda.disposition, 'required'), grantIsLive(now))),
		listTemplates(db, locales)
	]);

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
