import { and, asc, desc, eq, gt, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
	accessGrant,
	accessGrantDocument,
	accessGrantGroup,
	accessGrantNda,
	accessGrantTier,
	accessGroup,
	accessRequest,
	accessRequestDocument,
	document,
	documentFile,
	documentGroup,
	requester
} from '../db/schema';
import { recordEvent, type StaffAct } from '../audit';
import { groupByKey } from '../collections';
import { grantAgreements, validAcceptance } from '../nda/acceptance';
import { DefaultTemplateMissing, proposeFrom, proposeRequirements } from '../nda/requirements';
import { acceptanceScopeSetting, defaultTemplateSetting } from '../nda/settings';
import { signableAgreements } from '../nda/templates';
import { getConfig } from '../config';
import { defineSetting } from '../settings';
import { restrictedAnswers } from './restricted-answers';
import {
	grantGroups,
	grantTiers,
	PHASE_TIERS,
	requestTiers,
	setGrantGroups,
	setGrantTiers
} from './scope';
import { OPEN_REQUEST_STATUSES } from '../../access-types';
import type { ScopeTier } from '../../access-types';
import type { GatedTier } from '../../content-types';
import type { GrantState } from '../../nda-types';
import type { Db } from '../db';
import { publishedDocument } from '../content/documents';

export interface DeliveryOptions {
	locales: readonly string[];
}

export type { GrantState };

/** Null for a grant that never began; `granted_at` is the approval, which an agreement can hold up. */
export const grantStartedAt = sql`(${accessGrant.expiresAt} - make_interval(secs => ${accessGrant.termDays} * 86400.0))`;

export async function createGrant(
	db: Db,
	input: {
		requesterId: string;
		requestId: string | null;
		documentIds: readonly string[];
		tiers: readonly ScopeTier[];
		groupIds: readonly string[];
		expiresAt: Date | null;
		acceptanceDueAt: Date | null;
		termDays: number;
	}
): Promise<{ grantId: string; expiresAt: Date | null }> {
	return db.transaction(async (tx) => {
		const [row] = await tx
			.insert(accessGrant)
			.values({
				requesterId: input.requesterId,
				requestId: input.requestId,
				termDays: input.termDays,
				expiresAt: input.expiresAt,
				acceptanceDueAt: input.acceptanceDueAt
			})
			.returning({ id: accessGrant.id });

		if (!row) throw new Error('failed to create grant');

		if (input.documentIds.length > 0) {
			await tx
				.insert(accessGrantDocument)
				.values(
					[...new Set(input.documentIds)].map((documentId) => ({ grantId: row.id, documentId }))
				);
		}

		await setGrantTiers(tx, row.id, input.tiers);
		await setGrantGroups(tx, row.id, input.groupIds);

		return { grantId: row.id, expiresAt: input.expiresAt };
	});
}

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

/** Includes a grant waiting on an acceptance, which `grantConfersDocument` excludes. */
export function grantIsLive(now: Date): SQL {
	return and(
		isNull(accessGrant.revokedAt),
		or(
			gt(accessGrant.expiresAt, now),
			and(isNull(accessGrant.expiresAt), gt(accessGrant.acceptanceDueAt, now))
		)
	)!;
}

export function grantIsRunning(): SQL {
	return and(isNull(accessGrant.revokedAt), gt(accessGrant.expiresAt, sql`now()`))!;
}

export function grantIsWaiting(): SQL {
	return and(
		isNull(accessGrant.expiresAt),
		isNull(accessGrant.revokedAt),
		isNull(accessGrant.closedAt)
	)!;
}

/** Publishing asks for no file, and a document's last one can be deleted. */
const hasFile = sql<boolean>`EXISTS (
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
function grantConfersDocument() {
	return and(
		grantIsRunning(),
		publishedDocument(),
		inArray(document.tier, [...PHASE_TIERS]),
		grantCoversDocument()
	)!;
}

interface ConferredRow {
	grantId: string;
	requesterId: string;
	documentId: string;
	expiresAt: Date | null;
	tier: string;
	hasFile: boolean;
	groupTemplateIds: (string | null)[];
}

function conferredSelect(db: Db, where: SQL | undefined, covers: SQL = grantConfersDocument()) {
	return db
		.select({
			grantId: accessGrant.id,
			requesterId: accessGrant.requesterId,
			documentId: document.id,
			expiresAt: accessGrant.expiresAt,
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

function foldConferred(rows: readonly ConferredSelectRow[]): ConferredRow[] {
	const byPair = groupByKey(rows, (row) => `${row.grantId}:${row.documentId}`);

	return [...byPair.values()].map((bucket) => {
		const row = bucket[0]!;

		return {
			grantId: row.grantId,
			requesterId: row.requesterId,
			documentId: row.documentId,
			expiresAt: row.expiresAt,
			tier: row.tier,
			hasFile: row.hasFile,
			groupTemplateIds: bucket.map((entry) => entry.groupTemplateId)
		};
	});
}

function rowsAreGated(rows: readonly ConferredRow[]): boolean {
	return rows.some((row) => row.tier === 'nda' || row.groupTemplateIds.some((id) => id !== null));
}

/**
 * The current mapping, not the rows frozen at the decision. An `nda` document with no default
 * agreement is `unresolvable`: never deliverable.
 */
async function currentRequirements(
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

async function coveredRows(db: Db, where: SQL | undefined): Promise<ConferredRow[]> {
	return foldConferred(
		await conferredSelect(
			db,
			where,
			and(publishedDocument(), inArray(document.tier, [...PHASE_TIERS]), grantCoversDocument())!
		)
	);
}

/** May only remove rows: re-evaluating agreements must never widen a past decision. */
async function narrowByAgreements(
	db: Db,
	rows: readonly ConferredRow[],
	options: DeliveryOptions
): Promise<ConferredRow[]> {
	return (await applyGate(db, rows, options)).delivered;
}

type HeldRow = ConferredRow & { outstanding: string[] };

/** An unresolvable document is in neither list: no agreement would open it. */
async function applyGate(
	db: Db,
	rows: readonly ConferredRow[],
	options: DeliveryOptions
): Promise<{ delivered: ConferredRow[]; held: HeldRow[] }> {
	if (rows.length === 0) return { delivered: [], held: [] };

	if (!rowsAreGated(rows)) return { delivered: [...rows], held: [] };

	const [{ required, unresolvable }, waived, scope, people] = await Promise.all([
		currentRequirements(db, rows),
		waivedAgreements(
			db,
			rows.map((row) => row.grantId)
		),
		acceptanceScopeSetting.get(db),
		db
			.select({ id: requester.id, companyDomain: requester.companyDomain })
			.from(requester)
			.where(inArray(requester.id, [...new Set(rows.map((row) => row.requesterId))]))
	]);

	const domains = new Map(people.map((row) => [row.id, row.companyDomain]));

	const known = new Map<string, boolean>();
	const holds = async (requesterId: string, templateId: string): Promise<boolean> => {
		const cacheKey = `${requesterId}:${templateId}`;
		const cached = known.get(cacheKey);
		if (cached !== undefined) return cached;

		const companyDomain = domains.get(requesterId);
		const valid =
			companyDomain !== undefined &&
			(await validAcceptance(db, {
				requesterId,
				companyDomain,
				templateId,
				scope,
				locales: options.locales
			})) !== null;

		known.set(cacheKey, valid);
		return valid;
	};

	const delivered: ConferredRow[] = [];
	const held: HeldRow[] = [];

	for (const row of rows) {
		if (unresolvable.has(row.documentId)) continue;

		const outstanding: string[] = [];
		for (const templateId of required.get(row.documentId) ?? []) {
			if (waived.has(`${row.grantId}:${templateId}`)) continue;
			if (await holds(row.requesterId, templateId)) continue;
			outstanding.push(templateId);
		}

		if (outstanding.length === 0) delivered.push(row);
		else held.push({ ...row, outstanding });
	}

	return { delivered, held };
}

export async function countGrantDocuments(
	db: Db,
	grantId: string,
	options: DeliveryOptions
): Promise<number> {
	// Nothing gated means nothing to narrow, so the aggregate answers without loading the rows.
	const [summary] = await db
		.select({
			total: sql<number>`(count(DISTINCT ${document.id}) FILTER (WHERE ${hasFile}))::int`,
			gated: sql<
				boolean | null
			>`bool_or(${document.tier} = 'nda' OR ${accessGroup.ndaTemplateId} IS NOT NULL)`
		})
		.from(accessGrant)
		.innerJoin(document, grantConfersDocument())
		.leftJoin(documentGroup, eq(documentGroup.documentId, document.id))
		.leftJoin(accessGroup, eq(accessGroup.id, documentGroup.groupId))
		.where(eq(accessGrant.id, grantId));

	if (!summary) return 0;
	if (!summary.gated) return summary.total;

	const rows = foldConferred(await conferredSelect(db, eq(accessGrant.id, grantId)));

	return (await narrowByAgreements(db, rows, options)).filter((row) => row.hasFile).length;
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

export async function grantedDocuments(
	db: Db,
	requesterId: string,
	options: DeliveryOptions & { documentId?: string }
): Promise<{ documentId: string; expiresAt: Date }[]> {
	const conferred = foldConferred(
		await conferredSelect(
			db,
			and(
				eq(accessGrant.requesterId, requesterId),
				options.documentId ? eq(document.id, options.documentId) : undefined
			)
		)
	);

	const rows = await narrowByAgreements(db, conferred, options);

	const latest = new Map<string, Date>();
	for (const row of rows) {
		const expiresAt = row.expiresAt!;
		const seen = latest.get(row.documentId);
		if (!seen || expiresAt > seen) latest.set(row.documentId, expiresAt);
	}

	return [...latest].map(([documentId, expiresAt]) => ({ documentId, expiresAt }));
}

/**
 * `waiting` opens on acceptance; `unavailable` needs an agreement nobody can accept, or a file. For
 * display only: `mayDownload` never asks it.
 */
export async function heldBackDocuments(
	db: Db,
	requesterId: string,
	options: DeliveryOptions,
	now = new Date()
): Promise<{ waiting: string[]; unavailable: string[] }> {
	const live = and(eq(accessGrant.requesterId, requesterId), grantIsLive(now));
	const [{ delivered, held }, agreements] = await Promise.all([
		coveredRows(db, live).then((rows) => applyGate(db, rows, options)),
		grantAgreements(db, live, options)
	]);
	const signable = new Set(
		[...agreements.values()].flatMap(({ owed }) =>
			owed.filter((agreement) => agreement.signable).map(({ templateId }) => templateId)
		)
	);
	// Not from the documents alone: a waiting grant may owe an agreement only for its answers.
	const outstandingByGrant = new Map(
		[...agreements].map(([grantId, { owed }]) => [
			grantId,
			owed.filter((agreement) => !agreement.acceptedAt).map(({ templateId }) => templateId)
		])
	);

	const waiting = new Set<string>();
	const unavailable = new Set<string>();
	for (const row of [...held, ...delivered.map((row) => ({ ...row, outstanding: [] }))]) {
		const blockers =
			row.expiresAt === null ? (outstandingByGrant.get(row.grantId) ?? []) : row.outstanding;
		if (blockers.length === 0) {
			// A running grant lists its documents itself, with or without a file.
			if (row.expiresAt === null && !row.hasFile) unavailable.add(row.documentId);
			continue;
		}
		const list = blockers.every((templateId) => signable.has(templateId)) ? waiting : unavailable;
		list.add(row.documentId);
	}

	return {
		waiting: [...waiting],
		unavailable: [...unavailable].filter((id) => !waiting.has(id))
	};
}

export async function agreementOwed(
	db: Db,
	requesterId: string,
	templateId: string,
	options: DeliveryOptions,
	now = new Date()
): Promise<boolean> {
	if ((await signableAgreements(db, [templateId], options.locales)).size === 0) return false;

	const owed = await owedAgreements(
		db,
		and(eq(accessGrant.requesterId, requesterId), grantIsLive(now))
	);
	if ([...owed.values()].some((grant) => grant.owed.includes(templateId))) return true;

	const defaultTemplate = await defaultTemplateSetting.get(db);
	const open = await db
		.select({ id: accessRequest.id })
		.from(accessRequest)
		.where(
			and(
				eq(accessRequest.requesterId, requesterId),
				inArray(accessRequest.status, [...OPEN_REQUEST_STATUSES])
			)
		);

	for (const request of open) {
		const [named, tiers] = await Promise.all([
			db
				.select({ documentId: accessRequestDocument.documentId })
				.from(accessRequestDocument)
				.where(eq(accessRequestDocument.requestId, request.id)),
			requestTiers(db, request.id)
		]);

		try {
			const proposal = await proposeRequirements(
				db,
				{ documentIds: named.map((row) => row.documentId), tiers, groupIds: [] },
				{ defaultTemplateId: defaultTemplate }
			);
			if (proposal.includes(templateId)) return true;
		} catch (cause) {
			if (!(cause instanceof DefaultTemplateMissing)) throw cause;
		}
	}

	return false;
}

export async function mayDownload(
	db: Db,
	requesterId: string,
	documentId: string,
	options: DeliveryOptions
): Promise<boolean> {
	return (await grantedDocuments(db, requesterId, { ...options, documentId })).length > 0;
}

/** Whether this call revoked it; a second submit records no event. */
export async function revokeGrant(db: Db, grantId: string, by: StaffAct): Promise<boolean> {
	return db.transaction(async (tx) => {
		// The predicates keep a second submit or a stale form from rewriting how a grant ended.
		const revoked = await tx
			.update(accessGrant)
			.set({ revokedAt: new Date(), revokedByStaffId: by.staffId })
			.where(
				and(
					eq(accessGrant.id, grantId),
					isNull(accessGrant.revokedAt),
					isNull(accessGrant.closedAt),
					or(isNull(accessGrant.expiresAt), gt(accessGrant.expiresAt, sql`now()`))
				)
			)
			.returning({ id: accessGrant.id });
		if (revoked.length === 0) return false;

		// No requester personal data in meta: erasure cannot reach it.
		await recordEvent(tx, {
			action: 'access_grant.revoked',
			actor: { type: 'staff', id: by.staffId },
			subjectType: 'access_grant',
			subjectId: grantId,
			ip: by.ip,
			ua: by.ua
		});
		return true;
	});
}

export interface AdminGrantRow {
	id: string;
	requesterId: string;
	email: string;
	name: string;
	company: string;
	requesterPurged: boolean;
	tiers: ScopeTier[];
	groupIds: string[];
	documentCount: number;
	grantedAt: Date;
	expiresAt: Date | null;
	acceptanceDueAt: Date | null;
	revokedAt: Date | null;
	state: GrantState;
}

export function grantState(
	row: { revokedAt: Date | null; expiresAt: Date | null; acceptanceDueAt: Date | null },
	now: Date
): GrantState {
	if (row.revokedAt) return 'revoked';

	if (row.expiresAt === null) {
		// `access_grant_inert_check` guarantees a deadline; the `??` is for the type checker.
		return (row.acceptanceDueAt ?? now) <= now ? 'unaccepted' : 'pending_acceptance';
	}

	return row.expiresAt <= now ? 'expired' : 'active';
}

export async function listGrantsForAdmin(db: Db, now = new Date()): Promise<AdminGrantRow[]> {
	const rows = await db
		.select({
			id: accessGrant.id,
			requesterId: accessGrant.requesterId,
			grantedAt: accessGrant.grantedAt,
			expiresAt: accessGrant.expiresAt,
			acceptanceDueAt: accessGrant.acceptanceDueAt,
			revokedAt: accessGrant.revokedAt,
			email: requester.email,
			name: requester.name,
			company: requester.company,
			requesterPurged: sql<boolean>`${requester.purgedAt} is not null`
		})
		.from(accessGrant)
		.innerJoin(requester, eq(accessGrant.requesterId, requester.id))
		.orderBy(desc(accessGrant.grantedAt));

	if (rows.length === 0) return [];

	// One array parameter: Postgres refuses more than 65,535.
	const ids = sql`ANY(${sql.param(rows.map((row) => row.id))}::uuid[])`;

	const [counts, tierRows, groupRows] = await Promise.all([
		db
			.select({ grantId: accessGrantDocument.grantId, count: sql<number>`count(*)::int` })
			.from(accessGrantDocument)
			.where(sql`${accessGrantDocument.grantId} = ${ids}`)
			.groupBy(accessGrantDocument.grantId),
		db
			.select({ grantId: accessGrantTier.grantId, tier: accessGrantTier.tier })
			.from(accessGrantTier)
			.where(sql`${accessGrantTier.grantId} = ${ids}`)
			.orderBy(asc(accessGrantTier.tier)),
		db
			.select({ grantId: accessGrantGroup.grantId, groupId: accessGrantGroup.groupId })
			.from(accessGrantGroup)
			.where(sql`${accessGrantGroup.grantId} = ${ids}`)
	]);

	const countByGrant = new Map(counts.map((row) => [row.grantId, row.count]));
	const tiers = groupByKey(tierRows, (row) => row.grantId);
	const groups = groupByKey(groupRows, (row) => row.grantId);

	return rows.map((row) => ({
		...row,
		tiers: (tiers.get(row.id) ?? []).map((tier) => tier.tier as ScopeTier),
		groupIds: (groups.get(row.id) ?? []).map((group) => group.groupId),
		documentCount: countByGrant.get(row.id) ?? 0,
		state: grantState(row, now)
	}));
}

export interface AdminGrantDetail extends AdminGrantRow {
	companyDomain: string;
	termDays: number;
	requestId: string | null;
}

export async function getGrantForAdmin(
	db: Db,
	id: string,
	now = new Date()
): Promise<AdminGrantDetail | null> {
	const [row] = await db
		.select({
			id: accessGrant.id,
			requesterId: accessGrant.requesterId,
			requestId: accessGrant.requestId,
			termDays: accessGrant.termDays,
			grantedAt: accessGrant.grantedAt,
			expiresAt: accessGrant.expiresAt,
			acceptanceDueAt: accessGrant.acceptanceDueAt,
			revokedAt: accessGrant.revokedAt,
			email: requester.email,
			name: requester.name,
			company: requester.company,
			companyDomain: requester.companyDomain,
			requesterPurged: sql<boolean>`${requester.purgedAt} is not null`
		})
		.from(accessGrant)
		.innerJoin(requester, eq(accessGrant.requesterId, requester.id))
		.where(eq(accessGrant.id, id))
		.limit(1);

	if (!row) return null;

	const [documents, tiers, groupIds] = await Promise.all([
		db
			.select({ count: sql<number>`count(*)::int` })
			.from(accessGrantDocument)
			.where(eq(accessGrantDocument.grantId, id)),
		grantTiers(db, id),
		grantGroups(db, id)
	]);

	return {
		...row,
		tiers,
		groupIds,
		documentCount: documents[0]?.count ?? 0,
		state: grantState(row, now)
	};
}

export const grantDefaultDaysSetting = defineSetting<number>(
	'access.grant_default_days',
	z.number().int().positive().max(3650),
	() => getConfig().accessGrantDefaultDays
);
