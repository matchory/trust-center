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
import { grantIsLive, grantIsRunning, grantPhase, type GrantPhase } from './grant-state';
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

/** Tier and status are read now, so an unpublished document stops being downloadable at once. */
export function grantConfersDocument() {
	return and(
		grantIsRunning(),
		publishedDocument(),
		inArray(document.tier, [...PHASE_TIERS]),
		grantCoversDocument()
	)!;
}

export interface ConferredRow {
	grantId: string;
	requesterId: string;
	documentId: string;
	expiresAt: Date | null;
	phase: GrantPhase;
	tier: string;
	hasFile: boolean;
	groupTemplateIds: (string | null)[];
}

export function conferredSelect(
	db: Db,
	where: SQL | undefined,
	covers: SQL = grantConfersDocument()
) {
	return db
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
		.innerJoin(document, covers)
		.leftJoin(documentGroup, eq(documentGroup.documentId, document.id))
		.leftJoin(accessGroup, eq(accessGroup.id, documentGroup.groupId))
		.where(where);
}

interface ConferredSelectRow extends Omit<ConferredRow, 'groupTemplateIds'> {
	groupTemplateId: string | null;
}

export function foldConferred(rows: readonly ConferredSelectRow[]): ConferredRow[] {
	const byPair = groupByKey(rows, (row) => `${row.grantId}:${row.documentId}`);

	return [...byPair.values()].map((bucket) => {
		const row = bucket[0]!;

		return {
			grantId: row.grantId,
			requesterId: row.requesterId,
			documentId: row.documentId,
			expiresAt: row.expiresAt,
			phase: row.phase,
			tier: row.tier,
			hasFile: row.hasFile,
			groupTemplateIds: bucket.map((entry) => entry.groupTemplateId)
		};
	});
}

export function rowsAreGated(rows: readonly ConferredRow[]): boolean {
	return rows.some((row) => row.tier === 'nda' || row.groupTemplateIds.some((id) => id !== null));
}

/**
 * The current mapping, not the rows frozen at the decision. An `nda` document with no default
 * agreement is `unresolvable`: never deliverable.
 */
export async function currentRequirements(
	db: Db,
	rows: readonly ConferredRow[]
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
export async function waivedAgreements(db: Db, grantIds: readonly string[]): Promise<Set<string>> {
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

/** Whether or not the grant has started and its agreement is accepted. */
export async function countGrantAnswerScope(db: Db, grantId: string): Promise<number> {
	const rows = await coveredAnswers(db, eq(accessGrant.id, grantId));
	return rows.reduce((sum, row) => sum + row.count, 0);
}

/** Unlike `countGrantDocuments`, counts for a grant whose clock has not started. */
export async function countGrantScope(db: Db, grantId: string): Promise<number> {
	const [row] = await db
		.select({ total: sql<number>`count(DISTINCT ${document.id})::int` })
		.from(accessGrant)
		.innerJoin(
			document,
			and(
				publishedDocument(),
				hasFile,
				inArray(document.tier, [...PHASE_TIERS]),
				grantCoversDocument()
			)
		)
		.where(eq(accessGrant.id, grantId));

	return row?.total ?? 0;
}

export interface GrantObligation {
	requesterId: string;
	owed: string[];
	/** Documents, and tiers of answers, that open once what it owes is accepted. */
	deliverable: number;
	owedByItem: string[][];
	unresolvable: number;
}

/** Ignores the clock: a waiting grant owes too. One that covers nothing published is absent. */
export async function owedAgreements(
	db: Db,
	where: SQL | undefined
): Promise<Map<string, GrantObligation>> {
	const [rows, answers] = await Promise.all([coveredRows(db, where), coveredAnswers(db, where)]);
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

	const obligations = new Map<string, GrantObligation>();
	const obligationOf = (row: { grantId: string; requesterId: string }) => {
		const obligation = obligations.get(row.grantId) ?? {
			requesterId: row.requesterId,
			owed: [],
			deliverable: 0,
			owedByItem: [],
			unresolvable: 0
		};
		obligations.set(row.grantId, obligation);
		return obligation;
	};
	const owe = (obligation: GrantObligation, asks: readonly string[]) => {
		for (const templateId of asks) {
			if (!obligation.owed.includes(templateId)) obligation.owed.push(templateId);
		}
	};

	for (const row of rows) {
		const obligation = obligationOf(row);

		if (unresolvable.has(row.documentId)) {
			obligation.unresolvable++;
			continue;
		}

		const asks = (required.get(row.documentId) ?? []).filter(
			(templateId) => !waived.has(`${row.grantId}:${templateId}`)
		);
		owe(obligation, asks);

		if (!row.hasFile) continue;
		obligation.deliverable++;
		obligation.owedByItem.push(asks);
	}

	for (const row of answers) {
		const obligation = obligationOf(row);
		const waiver = waived.has(`${row.grantId}:${row.templateId}`);
		const asks = row.templateId && !waiver ? [row.templateId] : [];
		owe(obligation, asks);
		obligation.deliverable++;
		obligation.owedByItem.push(asks);
	}

	for (const obligation of obligations.values()) obligation.owed.sort();
	return obligations;
}

export async function coveredRows(db: Db, where: SQL | undefined): Promise<ConferredRow[]> {
	return foldConferred(
		await conferredSelect(
			db,
			where,
			and(publishedDocument(), inArray(document.tier, [...PHASE_TIERS]), grantCoversDocument())!
		)
	);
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
		coveredRows(db, and(where, documentId ? eq(document.id, documentId) : undefined)),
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
