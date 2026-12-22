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
	documentGroup,
	requester,
	setting
} from '../db/schema';
import { groupByKey } from '../collections';
import { validAcceptance } from '../nda/acceptance';
import { DefaultTemplateMissing, proposeFrom, proposeRequirements } from '../nda/requirements';
import { acceptanceScope, defaultTemplateId } from '../nda/settings';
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
import type { GrantState } from '../../nda-types';
import type { Db } from '../db';
import { publishedDocument } from '../content/documents';

export interface DeliveryOptions {
	locales: readonly string[];
}

export type { GrantState };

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

function grantCoversDocument() {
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
		isNull(accessGrant.revokedAt),
		gt(accessGrant.expiresAt, sql`now()`),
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
	groupTemplateIds: (string | null)[];
}

function conferredSelect(db: Db, where: SQL | undefined) {
	return db
		.select({
			grantId: accessGrant.id,
			requesterId: accessGrant.requesterId,
			documentId: document.id,
			expiresAt: accessGrant.expiresAt,
			tier: document.tier,
			groupTemplateId: accessGroup.ndaTemplateId
		})
		.from(accessGrant)
		.innerJoin(document, grantConfersDocument())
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
			groupTemplateIds: bucket.map((entry) => entry.groupTemplateId)
		};
	});
}

/** May only remove rows: re-evaluating agreements must never widen a past decision. */
async function narrowByAgreements(
	db: Db,
	rows: readonly ConferredRow[],
	options: DeliveryOptions
): Promise<ConferredRow[]> {
	if (rows.length === 0) return [];

	const gated = rows.some(
		(row) => row.tier === 'nda' || row.groupTemplateIds.some((id) => id !== null)
	);
	if (!gated) return [...rows];

	const [defaultTemplate, waivers, scope, people] = await Promise.all([
		defaultTemplateId(db),
		db
			.select({ grantId: accessGrantNda.grantId, templateId: accessGrantNda.ndaTemplateId })
			.from(accessGrantNda)
			.where(
				and(
					inArray(
						accessGrantNda.grantId,
						rows.map((row) => row.grantId)
					),
					eq(accessGrantNda.disposition, 'waived')
				)
			),
		acceptanceScope(db),
		db
			.select({ id: requester.id, companyDomain: requester.companyDomain })
			.from(requester)
			.where(inArray(requester.id, [...new Set(rows.map((row) => row.requesterId))]))
	]);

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
			// Fails closed: an `nda`-tier document with no default agreement is undeliverable, not ungated.
			if (!(cause instanceof DefaultTemplateMissing)) throw cause;
			unresolvable.add(row.documentId);
		}
	}

	const waived = new Set(waivers.map((row) => `${row.grantId}:${row.templateId}`));
	const domains = new Map(people.map((row) => [row.id, row.companyDomain]));

	const held = new Map<string, boolean>();
	const holds = async (requesterId: string, templateId: string): Promise<boolean> => {
		const cacheKey = `${requesterId}:${templateId}`;
		const cached = held.get(cacheKey);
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

		held.set(cacheKey, valid);
		return valid;
	};

	const delivered: ConferredRow[] = [];

	for (const row of rows) {
		if (unresolvable.has(row.documentId)) continue;

		let satisfied = true;
		for (const templateId of required.get(row.documentId) ?? []) {
			if (waived.has(`${row.grantId}:${templateId}`)) continue;
			if (await holds(row.requesterId, templateId)) continue;
			satisfied = false;
			break;
		}

		if (satisfied) delivered.push(row);
	}

	return delivered;
}

export async function countGrantDocuments(
	db: Db,
	grantId: string,
	options: DeliveryOptions
): Promise<number> {
	// Nothing gated means nothing to narrow, so the aggregate answers without loading the rows.
	const [summary] = await db
		.select({
			total: sql<number>`count(DISTINCT ${document.id})::int`,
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

	return (await narrowByAgreements(db, rows, options)).length;
}

/** Unlike `countGrantDocuments`, counts for a grant whose clock has not started. */
export async function countGrantScope(db: Db, grantId: string): Promise<number> {
	const [row] = await db
		.select({ total: sql<number>`count(DISTINCT ${document.id})::int` })
		.from(accessGrant)
		.innerJoin(
			document,
			and(publishedDocument(), inArray(document.tier, [...PHASE_TIERS]), grantCoversDocument())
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

export async function documentsAwaitingAcceptance(
	db: Db,
	requesterId: string,
	now = new Date()
): Promise<string[]> {
	const rows = await db
		.selectDistinct({ documentId: document.id })
		.from(accessGrant)
		.innerJoin(
			document,
			and(publishedDocument(), inArray(document.tier, [...PHASE_TIERS]), grantCoversDocument())
		)
		.where(
			and(eq(accessGrant.requesterId, requesterId), isNull(accessGrant.expiresAt), grantIsLive(now))
		);

	return rows.map((row) => row.documentId);
}

export async function agreementOwed(
	db: Db,
	requesterId: string,
	templateId: string,
	now = new Date()
): Promise<boolean> {
	const [frozen] = await db
		.select({ grantId: accessGrantNda.grantId })
		.from(accessGrantNda)
		.innerJoin(accessGrant, eq(accessGrant.id, accessGrantNda.grantId))
		.where(
			and(
				eq(accessGrant.requesterId, requesterId),
				eq(accessGrantNda.ndaTemplateId, templateId),
				eq(accessGrantNda.disposition, 'required'),
				grantIsLive(now)
			)
		)
		.limit(1);
	if (frozen) return true;

	const defaultTemplate = await defaultTemplateId(db);
	const requires = (scoped: Parameters<typeof proposeFrom>[0]): boolean => {
		try {
			return proposeFrom(scoped, { defaultTemplateId: defaultTemplate }).includes(templateId);
		} catch (cause) {
			if (cause instanceof DefaultTemplateMissing) return false;
			throw cause;
		}
	};

	const conferred = foldConferred(
		await conferredSelect(db, eq(accessGrant.requesterId, requesterId))
	);
	if (conferred.length > 0) {
		const waived = new Set(
			(
				await db
					.select({ grantId: accessGrantNda.grantId })
					.from(accessGrantNda)
					.where(
						and(
							inArray(
								accessGrantNda.grantId,
								conferred.map((row) => row.grantId)
							),
							eq(accessGrantNda.ndaTemplateId, templateId),
							eq(accessGrantNda.disposition, 'waived')
						)
					)
			).map((row) => row.grantId)
		);

		const owed = conferred.some(
			(row) =>
				!waived.has(row.grantId) &&
				requires([{ id: row.documentId, tier: row.tier, groupTemplateIds: row.groupTemplateIds }])
		);
		if (owed) return true;
	}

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

export async function revokeGrant(db: Db, grantId: string, staffUserId: string): Promise<boolean> {
	const revoked = await db
		.update(accessGrant)
		.set({ revokedAt: new Date(), revokedByStaffId: staffUserId })
		.where(and(eq(accessGrant.id, grantId), isNull(accessGrant.revokedAt)))
		.returning({ id: accessGrant.id });

	return revoked.length > 0;
}

export interface AdminGrantRow {
	id: string;
	requesterId: string;
	email: string;
	name: string;
	company: string;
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
			company: requester.company
		})
		.from(accessGrant)
		.innerJoin(requester, eq(accessGrant.requesterId, requester.id))
		.orderBy(desc(accessGrant.grantedAt));

	if (rows.length === 0) return [];

	const ids = rows.map((row) => row.id);

	const [counts, tierRows, groupRows] = await Promise.all([
		db
			.select({ grantId: accessGrantDocument.grantId, count: sql<number>`count(*)::int` })
			.from(accessGrantDocument)
			.where(inArray(accessGrantDocument.grantId, ids))
			.groupBy(accessGrantDocument.grantId),
		db
			.select({ grantId: accessGrantTier.grantId, tier: accessGrantTier.tier })
			.from(accessGrantTier)
			.where(inArray(accessGrantTier.grantId, ids))
			.orderBy(asc(accessGrantTier.tier)),
		db
			.select({ grantId: accessGrantGroup.grantId, groupId: accessGrantGroup.groupId })
			.from(accessGrantGroup)
			.where(inArray(accessGrantGroup.grantId, ids))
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
			companyDomain: requester.companyDomain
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

export const GRANT_DEFAULT_DAYS_SETTING_KEY = 'access.grant_default_days';

const grantDays = z.number().int().positive().max(3650);

export async function defaultGrantDays(db: Db, fallback: number): Promise<number> {
	const [row] = await db
		.select()
		.from(setting)
		.where(eq(setting.key, GRANT_DEFAULT_DAYS_SETTING_KEY))
		.limit(1);

	const parsed = grantDays.safeParse(row?.value);
	return parsed.success ? parsed.data : fallback;
}

export async function setDefaultGrantDays(db: Db, days: number): Promise<void> {
	await db
		.insert(setting)
		.values({ key: GRANT_DEFAULT_DAYS_SETTING_KEY, value: grantDays.parse(days) })
		.onConflictDoUpdate({
			target: setting.key,
			set: { value: grantDays.parse(days), updatedAt: new Date() }
		});
}
