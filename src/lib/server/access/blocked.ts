import { eq } from 'drizzle-orm';
import { groupByKey } from '../collections';
import { accessGrantNda } from '../db/schema';
import { listTemplates } from '../nda/templates';
import type { Db } from '../db';

/** An agreement a grant requires that cannot currently be rendered. */
export interface BlockedAgreement {
	slug: string;
	names: Record<string, string>;
	/** The enabled locales the effective version has no body for. */
	locales: string[];
}

/**
 * Spec §4: a live grant is *blocked* when it carries a `required` requirement
 * whose template has no effective version under the **currently enabled**
 * locale set.
 *
 * A grant cannot be born blocked — `recordRequirements` refuses a decision
 * whose required agreement has no renderable version, so the failure lands at
 * the decision, where a person is present, rather than at the click-through,
 * where one is not and `acceptance_due_at` is already running. It can only
 * *become* blocked, by exactly two drifts: the effective version was retired,
 * or `LOCALES` gained a locale the effective version has no body for.
 *
 * Three properties §4 requires, and they are why this is one function rather
 * than a query in each caller:
 *
 * - It asks `listTemplates`, which resolves `effectiveVersion` — the same
 *   predicate the gated download reaches through `validAcceptance`. A second,
 *   similar predicate would eventually disagree with the download, and the
 *   badge would lie in whichever direction was cheaper to compute.
 * - `locales` is a parameter, never snapshotted: drift is the condition being
 *   detected, and a snapshot cannot see it. Callers pass `getConfig().locales`.
 * - One check per distinct required template, not one per grant. Templates are
 *   few and grants are not.
 */
export async function blockedGrants(
	db: Db,
	locales: readonly string[]
): Promise<Map<string, BlockedAgreement[]>> {
	const [requirements, templates] = await Promise.all([
		db
			.select({ grantId: accessGrantNda.grantId, templateId: accessGrantNda.ndaTemplateId })
			.from(accessGrantNda)
			.where(eq(accessGrantNda.disposition, 'required')),
		listTemplates(db, locales)
	]);

	const blockedById = new Map(
		templates
			.filter((row) => row.effectiveVersionNumber === null)
			.map((row) => [row.id, { names: row.names, slug: row.slug, locales: row.blockedLocales }])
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
