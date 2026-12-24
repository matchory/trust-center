import { and, asc, desc, eq, inArray, ne, sql, type SQL } from 'drizzle-orm';
import { groupByKey } from '../collections';
import { accessRequest, accessRequestDocument, accessRequestTier, requester } from '../db/schema';
import { closedByErasure } from './erasure';
import { requestTiers } from './scope';
import { OPEN_REQUEST_STATUSES } from '../../access-types';
import type { AccessRequestStatus, ScopeTier } from '../../access-types';
import type { RequestSegment } from '../../admin-types';
import type { Db } from '../db';

export interface AdminRequestRow {
	id: string;
	status: AccessRequestStatus;
	email: string;
	name: string;
	company: string;
	companyDomain: string;
	tiers: ScopeTier[];
	documentCount: number;
	createdAt: Date;
	decidedAt: Date | null;
	/** Null on a decided request means a rule decided it. */
	decidedByStaffId: string | null;
	closedByErasure: boolean;
	requesterPurged: boolean;
}

export const DECIDED_REQUEST_STATUSES = ['approved', 'denied'] as const;

export function statusesForSegment(
	segment: RequestSegment
): readonly AccessRequestStatus[] | undefined {
	if (segment === 'pending') return OPEN_REQUEST_STATUSES;
	if (segment === 'decided') return DECIDED_REQUEST_STATUSES;
	return undefined;
}

/** `where` may read `requester`. */
export async function requestSegmentCounts(
	db: Db,
	where?: SQL
): Promise<Record<RequestSegment, number>> {
	const rows = await db
		.select({ status: accessRequest.status, count: sql<number>`count(*)::int` })
		.from(accessRequest)
		.leftJoin(requester, eq(accessRequest.requesterId, requester.id))
		.where(and(ne(accessRequest.status, 'unverified'), where))
		.groupBy(accessRequest.status);

	const open = new Set<string>(OPEN_REQUEST_STATUSES);
	const settled = new Set<string>(DECIDED_REQUEST_STATUSES);
	let pending = 0;
	let decided = 0;
	let all = 0;

	for (const row of rows) {
		all += row.count;
		if (open.has(row.status)) pending += row.count;
		else if (settled.has(row.status)) decided += row.count;
	}

	return { pending, decided, all };
}

export interface OpenRequestSummary {
	count: number;
	oldestAt: Date | null;
}

export async function openRequestSummary(db: Db): Promise<OpenRequestSummary> {
	const [row] = await db
		.select({
			count: sql<number>`count(*)::int`,
			// Not `sql<Date>`: a raw template skips drizzle's type mapping, so this arrives as text.
			oldestAt: sql<string | null>`min(${accessRequest.createdAt})::text`
		})
		.from(accessRequest)
		.where(inArray(accessRequest.status, [...OPEN_REQUEST_STATUSES]));

	return {
		count: row?.count ?? 0,
		oldestAt: row?.oldestAt ? new Date(row.oldestAt) : null
	};
}

export async function openRequestCount(db: Db): Promise<number> {
	return (await openRequestSummary(db)).count;
}

/** Short because the memo is per process: a longer one makes the e2e badge check order-dependent. */
const OPEN_REQUEST_CACHE_MS = 5_000;

let openRequestCache: { at: number; value: number } | null = null;

export function resetOpenRequestCache(): void {
	openRequestCache = null;
}

export async function cachedOpenRequestCount(db: Db): Promise<number> {
	const cached = openRequestCache;
	if (cached && Date.now() - cached.at < OPEN_REQUEST_CACHE_MS) return cached.value;

	const value = await openRequestCount(db);
	openRequestCache = { at: Date.now(), value };

	return value;
}

export interface ListRequestsOptions {
	statuses?: readonly AccessRequestStatus[];
	limit?: number;
	/** May read `requester`. */
	where?: SQL;
}

/** The requests nobody verified that `where` keeps: the list never shows them. */
export async function unverifiedCount(db: Db, where?: SQL): Promise<number> {
	const [row] = await db
		.select({ count: sql<number>`count(*)::int` })
		.from(accessRequest)
		.leftJoin(requester, eq(accessRequest.requesterId, requester.id))
		.where(and(eq(accessRequest.status, 'unverified'), where));
	return row?.count ?? 0;
}

export async function listRequestsForAdmin(
	db: Db,
	options: ListRequestsOptions = {}
): Promise<AdminRequestRow[]> {
	const base = db
		.select({
			id: accessRequest.id,
			status: accessRequest.status,
			createdAt: accessRequest.createdAt,
			decidedAt: accessRequest.decidedAt,
			decidedByStaffId: accessRequest.decidedByStaffId,
			email: requester.email,
			name: requester.name,
			company: requester.company,
			companyDomain: requester.companyDomain,
			closedByErasure,
			requesterPurged: sql<boolean>`${requester.purgedAt} is not null`
		})
		.from(accessRequest)
		.innerJoin(requester, eq(accessRequest.requesterId, requester.id))
		.where(
			and(
				ne(accessRequest.status, 'unverified'),
				options.statuses ? inArray(accessRequest.status, [...options.statuses]) : undefined,
				options.where
			)
		)
		.orderBy(desc(accessRequest.createdAt));

	const rows = await (options.limit === undefined ? base : base.limit(options.limit));

	if (rows.length === 0) return [];

	// One array parameter: Postgres refuses more than 65,535.
	const ids = sql`ANY(${sql.param(rows.map((row) => row.id))}::uuid[])`;

	const [counts, tierRows] = await Promise.all([
		db
			.select({ requestId: accessRequestDocument.requestId, count: sql<number>`count(*)::int` })
			.from(accessRequestDocument)
			.where(sql`${accessRequestDocument.requestId} = ${ids}`)
			.groupBy(accessRequestDocument.requestId),
		db
			.select({ requestId: accessRequestTier.requestId, tier: accessRequestTier.tier })
			.from(accessRequestTier)
			.where(sql`${accessRequestTier.requestId} = ${ids}`)
			.orderBy(asc(accessRequestTier.tier))
	]);

	const countByRequest = new Map(counts.map((row) => [row.requestId, row.count]));
	const tiers = groupByKey(tierRows, (row) => row.requestId);

	return rows.map((row) => ({
		...row,
		status: row.status as AccessRequestStatus,
		tiers: (tiers.get(row.id) ?? []).map((tier) => tier.tier as ScopeTier),
		documentCount: countByRequest.get(row.id) ?? 0
	}));
}

export interface AdminRequestDetail extends AdminRequestRow {
	justification: string | null;
	reason: string | null;
	requesterId: string;
	requesterLocale: string;
	questionAskedAt: Date | null;
	requestedDocumentIds: string[];
}

export async function getRequestForAdmin(db: Db, id: string): Promise<AdminRequestDetail | null> {
	const [row] = await db
		.select({
			id: accessRequest.id,
			status: accessRequest.status,
			justification: accessRequest.justification,
			reason: accessRequest.reason,
			createdAt: accessRequest.createdAt,
			decidedAt: accessRequest.decidedAt,
			decidedByStaffId: accessRequest.decidedByStaffId,
			questionAskedAt: accessRequest.questionAskedAt,
			requesterId: requester.id,
			email: requester.email,
			name: requester.name,
			company: requester.company,
			companyDomain: requester.companyDomain,
			requesterLocale: requester.locale,
			requesterPurged: sql<boolean>`${requester.purgedAt} is not null`,
			closedByErasure
		})
		.from(accessRequest)
		.innerJoin(requester, eq(accessRequest.requesterId, requester.id))
		.where(and(eq(accessRequest.id, id), ne(accessRequest.status, 'unverified')))
		.limit(1);

	if (!row) return null;

	const [scoped, tiers] = await Promise.all([
		db
			.select({ documentId: accessRequestDocument.documentId })
			.from(accessRequestDocument)
			.where(eq(accessRequestDocument.requestId, row.id)),
		requestTiers(db, row.id)
	]);

	return {
		...row,
		status: row.status as AccessRequestStatus,
		tiers,
		documentCount: scoped.length,
		requestedDocumentIds: scoped.map((entry) => entry.documentId)
	};
}
