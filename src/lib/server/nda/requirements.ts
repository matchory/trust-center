import { asc, eq, inArray, or, type SQL } from 'drizzle-orm';
import { accessGrantNda, accessGroup, document, documentGroup } from '../db/schema';
import { restrictedAnswers } from '../access/restricted-answers';
import { effectiveVersion } from './templates';
import type { NdaDisposition } from '../../nda-types';
import type { Db } from '../db';

export class DefaultTemplateMissing extends Error {}

export interface ScopedDocument {
	id: string;
	tier: string;
	groupTemplateIds: readonly (string | null)[];
}

/** A union, not an `else`: an `nda`-tier document needs the default beside its groups' agreements. */
export function proposeFrom(
	documents: readonly ScopedDocument[],
	options: { defaultTemplateId: string | null }
): string[] {
	const proposed = new Set<string>();

	for (const doc of documents) {
		for (const templateId of doc.groupTemplateIds) {
			if (templateId) proposed.add(templateId);
		}

		if (doc.tier === 'nda') {
			if (!options.defaultTemplateId) {
				throw new DefaultTemplateMissing(
					`document ${doc.id} is at the nda tier and no default agreement is configured`
				);
			}
			proposed.add(options.defaultTemplateId);
		}
	}

	return [...proposed];
}

/** The group filter is a subquery: on the join it would drop a document's other groups' agreements. */
export async function proposeRequirements(
	db: Db,
	scope: {
		documentIds: readonly string[];
		tiers: readonly string[];
		groupIds: readonly string[];
	},
	options: { defaultTemplateId: string | null }
): Promise<string[]> {
	const inScope = [
		scope.documentIds.length > 0 ? inArray(document.id, [...scope.documentIds]) : undefined,
		scope.tiers.length > 0 ? inArray(document.tier, [...scope.tiers]) : undefined,
		scope.groupIds.length > 0
			? inArray(
					document.id,
					db
						.select({ documentId: documentGroup.documentId })
						.from(documentGroup)
						.where(inArray(documentGroup.groupId, [...scope.groupIds]))
				)
			: undefined
	].filter((clause) => clause !== undefined);

	// `or()` of nothing is `undefined`, which would select the whole catalogue.
	if (inScope.length === 0) return [];

	const [documents, answers] = await Promise.all([
		scopedDocuments(db, or(...inScope)!),
		restrictedAnswers(db)
	]);
	const forAnswers = [...answers].flatMap(([tier, { templateId }]) =>
		templateId && scope.tiers.includes(tier) ? [templateId] : []
	);
	return [...new Set([...proposeFrom(documents, options), ...forAnswers])];
}

async function scopedDocuments(db: Db, where: SQL): Promise<ScopedDocument[]> {
	const rows = await db
		.select({ id: document.id, tier: document.tier, templateId: accessGroup.ndaTemplateId })
		.from(document)
		.leftJoin(documentGroup, eq(documentGroup.documentId, document.id))
		.leftJoin(accessGroup, eq(accessGroup.id, documentGroup.groupId))
		.where(where);

	const documents = new Map<
		string,
		{ id: string; tier: string; groupTemplateIds: (string | null)[] }
	>();
	for (const row of rows) {
		const scoped = documents.get(row.id) ?? { id: row.id, tier: row.tier, groupTemplateIds: [] };
		scoped.groupTemplateIds.push(row.templateId);
		documents.set(row.id, scoped);
	}

	return [...documents.values()];
}

export class RequirementNotRenderable extends Error {}

export interface RequirementChoice {
	templateId: string;
	disposition: NdaDisposition;
	reason: string | null;
}

export interface RequirementRow extends RequirementChoice {
	grantId: string;
	ndaTemplateId: string;
	decidedByStaffId: string | null;
}

/** Waivers are stored too: delivery re-derives the requirements and would re-impose an omitted one. */
export async function recordRequirements(
	db: Db,
	grantId: string,
	choices: readonly RequirementChoice[],
	staffUserId: string,
	options: { locales: readonly string[] }
): Promise<void> {
	for (const choice of choices) {
		if (choice.disposition !== 'required') continue;
		if (await effectiveVersion(db, choice.templateId, options.locales)) continue;

		throw new RequirementNotRenderable(
			`agreement ${choice.templateId} has no effective version in every enabled locale`
		);
	}

	await db.transaction(async (tx) => {
		await tx.delete(accessGrantNda).where(eq(accessGrantNda.grantId, grantId));
		if (choices.length === 0) return;

		const byTemplate = new Map(choices.map((choice) => [choice.templateId, choice]));
		await tx.insert(accessGrantNda).values(
			[...byTemplate.values()].map((choice) => ({
				grantId,
				ndaTemplateId: choice.templateId,
				disposition: choice.disposition,
				decidedByStaffId: staffUserId,
				reason: choice.reason
			}))
		);
	});
}

export async function grantRequirements(db: Db, grantId: string): Promise<RequirementRow[]> {
	const rows = await db
		.select()
		.from(accessGrantNda)
		.where(eq(accessGrantNda.grantId, grantId))
		.orderBy(asc(accessGrantNda.ndaTemplateId));

	return rows.map((row) => ({
		...row,
		templateId: row.ndaTemplateId,
		disposition: row.disposition as NdaDisposition
	}));
}
