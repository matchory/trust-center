import { and, asc, desc, eq, gt, isNull, or, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
	accessGrant,
	accessGrantDocument,
	accessGrantGroup,
	accessGrantTier,
	accessGroup,
	document,
	documentGroup,
	requester
} from '../db/schema';
import { recordEvent, type StaffAct } from '../audit';
import { groupByKey } from '../collections';
import { validAcceptance } from '../nda/acceptance';
import { acceptanceScopeSetting } from '../nda/settings';
import { getConfig } from '../config';
import { defineSetting } from '../settings';
import { grantAgreements } from './agreements';
import {
	conferredSelect,
	coveredRows,
	currentRequirements,
	foldConferred,
	grantConfersDocument,
	hasFile,
	rowsAreGated,
	waivedAgreements,
	type ConferredRow
} from './coverage';
import { grantIsLive, grantState } from './grant-state';
import { grantGroups, grantTiers, setGrantGroups, setGrantTiers } from './scope';
import type { ScopeTier } from '../../access-types';
import type { GrantState } from '../../nda-types';
import type { Db } from '../db';

export interface DeliveryOptions {
	locales: readonly string[];
}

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
