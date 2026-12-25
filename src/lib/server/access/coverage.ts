import { and, eq, inArray, or, sql, type SQL } from 'drizzle-orm';
import { groupByKey } from '../collections';
import { publishedDocument } from '../content/documents';
import {
	accessGrant,
	accessGrantDocument,
	accessGrantGroup,
	accessGrantNda,
	accessGrantTier,
	accessGroup,
	document,
	documentFile,
	documentGroup
} from '../db/schema';
import { DefaultTemplateMissing, proposeFrom } from '../nda/requirements';
import { defaultTemplateSetting } from '../nda/settings';
import { grantIsLive, grantPhase, type GrantPhase } from './grant-state';
import { restrictedAnswers } from './restricted-answers';
import { PHASE_TIERS } from './scope';
import type { GatedTier } from '../../content-types';
import type { Db } from '../db';

export function grantCoversDocument() {
	return or(
		sql`EXISTS (
			SELECT 1 FROM ${accessGrantDocument}
			WHERE ${accessGrantDocument.grantId} = ${accessGrant.id}
			  AND ${accessGrantDocument.documentId} = ${document.id}
		)`,
		sql`EXISTS (
			SELECT 1 FROM ${accessGrantTier}
			WHERE ${accessGrantTier.grantId} = ${accessGrant.id}
			  AND ${accessGrantTier.tier} = ${document.tier}
		)`,
		sql`EXISTS (
			SELECT 1 FROM ${accessGrantGroup}
			JOIN ${documentGroup}
			  ON ${documentGroup.groupId} = ${accessGrantGroup.groupId}
			WHERE ${accessGrantGroup.grantId} = ${accessGrant.id}
			  AND ${documentGroup.documentId} = ${document.id}
		)`
	)!;
}

/** Publishing asks for no file, and a document's last one can be deleted. */
export const hasFile = sql<boolean>`EXISTS (
	SELECT 1 FROM ${documentFile}
	WHERE ${documentFile.documentId} = ${document.id} AND ${documentFile.isCurrent}
)`;

export async function documentGrantCount(
	db: Db,
	documentId: string,
	now = new Date()
): Promise<number> {
	const [row] = await db
		.select({ count: sql<number>`count(*)::int` })
		.from(accessGrant)
		.innerJoin(document, eq(document.id, documentId))
		.where(and(grantIsLive(now), grantCoversDocument()));

	return row?.count ?? 0;
}

interface CoveredDocument {
	grantId: string;
	requesterId: string;
	documentId: string;
	expiresAt: Date | null;
	phase: GrantPhase;
	tier: string;
	hasFile: boolean;
	groupTemplateIds: (string | null)[];
}

async function coveredDocuments(db: Db, where: SQL | undefined): Promise<CoveredDocument[]> {
	const rows = await db
		.select({
			grantId: accessGrant.id,
			requesterId: accessGrant.requesterId,
			documentId: document.id,
			expiresAt: accessGrant.expiresAt,
			phase: grantPhase,
			tier: document.tier,
			hasFile,
			groupTemplateId: accessGroup.ndaTemplateId
		})
		.from(accessGrant)
		.innerJoin(
			document,
			and(publishedDocument(), inArray(document.tier, [...PHASE_TIERS]), grantCoversDocument())
		)
		.leftJoin(documentGroup, eq(documentGroup.documentId, document.id))
		.leftJoin(accessGroup, eq(accessGroup.id, documentGroup.groupId))
		.where(where);

	const byPair = groupByKey(rows, (row) => `${row.grantId}:${row.documentId}`);
	return [...byPair.values()].map((bucket) => {
		const { groupTemplateId: first, ...row } = bucket[0]!;
		return {
			...row,
			groupTemplateIds: [first, ...bucket.slice(1).map((entry) => entry.groupTemplateId)]
		};
	});
}

function rowsAreGated(rows: readonly CoveredDocument[]): boolean {
	return rows.some((row) => row.tier === 'nda' || row.groupTemplateIds.some((id) => id !== null));
}

/**
 * The current mapping, not the rows frozen at the decision. An `nda` document with no default
 * agreement is `unresolvable`: never deliverable.
 */
async function currentRequirements(
	db: Db,
	rows: readonly CoveredDocument[]
): Promise<{ required: Map<string, string[]>; unresolvable: Set<string> }> {
	const defaultTemplate = await defaultTemplateSetting.get(db);
	const required = new Map<string, string[]>();
	const unresolvable = new Set<string>();

	for (const row of rows) {
		if (required.has(row.documentId) || unresolvable.has(row.documentId)) continue;

		try {
			required.set(
				row.documentId,
				proposeFrom(
					[{ id: row.documentId, tier: row.tier, groupTemplateIds: row.groupTemplateIds }],
					{ defaultTemplateId: defaultTemplate }
				)
			);
		} catch (cause) {
			if (!(cause instanceof DefaultTemplateMissing)) throw cause;
			unresolvable.add(row.documentId);
		}
	}

	return { required, unresolvable };
}

/** As `grantId:templateId`. */
async function waivedAgreements(db: Db, grantIds: readonly string[]): Promise<Set<string>> {
	if (grantIds.length === 0) return new Set();
	const waivers = await db
		.select({ grantId: accessGrantNda.grantId, templateId: accessGrantNda.ndaTemplateId })
		.from(accessGrantNda)
		.where(
			and(
				inArray(accessGrantNda.grantId, [...new Set(grantIds)]),
				eq(accessGrantNda.disposition, 'waived')
			)
		);
	return new Set(waivers.map((row) => `${row.grantId}:${row.templateId}`));
}

/** One row per tier with answers that a grant covers whole. */
async function coveredAnswers(db: Db, where: SQL | undefined) {
	const answers = await restrictedAnswers(db);
	if (answers.size === 0) return [];

	const rows = await db
		.select({
			grantId: accessGrant.id,
			requesterId: accessGrant.requesterId,
			expiresAt: accessGrant.expiresAt,
			phase: grantPhase,
			tier: accessGrantTier.tier
		})
		.from(accessGrant)
		.innerJoin(accessGrantTier, eq(accessGrantTier.grantId, accessGrant.id))
		.where(and(where, inArray(accessGrantTier.tier, [...answers.keys()])));
	return rows.map((row) => ({ ...row, ...answers.get(row.tier as GatedTier)! }));
}

export type CoveredItem = (
	| { kind: 'document'; documentId: string; hasFile: boolean }
	| { kind: 'answers'; tier: GatedTier; count: number }
) & {
	/** Null when it needs the default agreement and none is set: nothing would open it. */
	asks: readonly string[] | null;
};

export interface GrantCoverage {
	requesterId: string;
	phase: GrantPhase;
	expiresAt: Date | null;
	items: CoveredItem[];
}

/**
 * What each grant covers and which agreements that asks for, by today's mapping and without those
 * the grant waived. One that covers nothing published is absent. `documentId` leaves out everything
 * else.
 */
export async function grantCoverage(
	db: Db,
	where: SQL | undefined,
	options: { documentId?: string } = {}
): Promise<Map<string, GrantCoverage>> {
	const { documentId } = options;
	const [rows, answers] = await Promise.all([
		coveredDocuments(db, and(where, documentId ? eq(document.id, documentId) : undefined)),
		documentId ? [] : coveredAnswers(db, where)
	]);
	const gated = rowsAreGated(rows);
	const [{ required, unresolvable }, waived] = await Promise.all([
		gated
			? currentRequirements(db, rows)
			: { required: new Map<string, string[]>(), unresolvable: new Set<string>() },
		waivedAgreements(db, [
			...(gated ? rows.map((row) => row.grantId) : []),
			...answers.filter((row) => row.templateId).map((row) => row.grantId)
		])
	]);
	const unwaived = (grantId: string, templateIds: readonly string[]) =>
		templateIds.filter((templateId) => !waived.has(`${grantId}:${templateId}`));

	const grants = new Map<string, GrantCoverage>();
	const add = (row: Omit<GrantCoverage, 'items'> & { grantId: string }, item: CoveredItem) => {
		const { requesterId, phase, expiresAt } = row;
		const grant = grants.get(row.grantId) ?? { requesterId, phase, expiresAt, items: [] };
		grants.set(row.grantId, grant);
		grant.items.push(item);
	};

	for (const row of rows) {
		add(row, {
			kind: 'document',
			documentId: row.documentId,
			hasFile: row.hasFile,
			asks: unresolvable.has(row.documentId)
				? null
				: unwaived(row.grantId, required.get(row.documentId) ?? [])
		});
	}
	for (const row of answers) {
		add(row, {
			kind: 'answers',
			tier: row.tier as GatedTier,
			count: row.count,
			asks: unwaived(row.grantId, row.templateId ? [row.templateId] : [])
		});
	}
	return grants;
}

export const agreementsAsked = (grant: GrantCoverage): string[] =>
	[...new Set(grant.items.flatMap((item) => item.asks ?? []))].sort();
