import { groupByKey } from '../collections';
import { grantIsLive, owedAgreements } from './grants';
import { listTemplates } from '../nda/templates';
import type { Db } from '../db';

/** An agreement a grant requires that cannot currently be rendered. */
export interface BlockedAgreement {
	/** The template row, so a sub-row can link to the thing that is broken. */
	id: string;
	slug: string;
	names: Record<string, string>;
	/** The enabled locales the effective version has no body for. */
	locales: string[];
}

/**
 * Spec §4: a live grant is *blocked* when it owes an agreement (under the
 * current mapping, `owedAgreements`) whose template has no effective version
 * under the **currently enabled** locale set.
 *
 * A grant is rarely born blocked — `recordRequirements` refuses a decision
 * whose required agreement has no renderable version, so the failure lands at
 * the decision, where a person is present, rather than at the click-through,
 * where one is not and `acceptance_due_at` is already running. It *becomes*
 * blocked by three drifts: the effective version was retired, `LOCALES` gained
 * a locale the effective version has no body for, or the mapping moved its
 * documents to an agreement that does not render.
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
 * - It reads **live** grants only. A revoked or lapsed grant confers nothing,
 *   so an agreement it required that has stopped rendering is not a problem
 *   anybody can fix — and `now` is a parameter for the same reason `locales`
 *   is, so a test can move the clock instead of the data.
 */
export async function blockedGrants(
	db: Db,
	locales: readonly string[],
	now = new Date()
): Promise<Map<string, BlockedAgreement[]>> {
	const [owed, templates] = await Promise.all([
		// **Live** grants, by `grantIsLive` rather than a copy of it: A6's take-down
		// count is its other caller, and §4 is explicit about what two copies of
		// this become. What each owes is the current mapping, as the download gate
		// reads it, so the badge names the agreement that actually stands in the way.
		owedAgreements(db, grantIsLive(now)),
		listTemplates(db, locales)
	]);
	const requirements = [...owed].flatMap(([grantId, templateIds]) =>
		templateIds.map((templateId) => ({ grantId, templateId }))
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
