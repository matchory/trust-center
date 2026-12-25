import { and, asc, desc, eq, gt, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
	accessGrant,
	accessGrantDocument,
	accessGrantGroup,
	accessGrantTier,
	requester
} from '../db/schema';
import { recordEvent, type StaffAct } from '../audit';
import { groupByKey } from '../collections';
import { getConfig } from '../config';
import { defineSetting } from '../settings';
import { grantState } from './grant-state';
import { grantGroups, grantTiers, setGrantGroups, setGrantTiers } from './scope';
import type { ScopeTier } from '../../access-types';
import type { GrantState } from '../../nda-types';
import type { Db } from '../db';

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
