import { and, asc, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import { groupByKey } from '../collections';
import { accessRequest, accessRequestDocument, accessRequestTier, requester } from '../db/schema';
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
	/**
	 * Null on a decided request means a rule decided it, not a person —
	 * `verify.ts`'s rule path sets `decidedAt` and never this, a staff decision
	 * sets both (spec §8.5.4). `RequestStateBadge` derives "auto-approved" from
	 * exactly that, which is why the row carries it. A staff id, not requester
	 * data, so §10 has nothing to say about it.
	 */
	decidedByStaffId: string | null;
}

/**
 * The statuses that mean a request is done with. `unverified` is neither this
 * nor open — the queue does not list it at all — which is why `all` in
 * `requestSegmentCounts` is a *sum* rather than a third status set.
 */
export const DECIDED_REQUEST_STATUSES = ['approved', 'denied'] as const;

/**
 * Which statuses a segment shows, or `undefined` for "every status the queue
 * lists" — which is not every status: `ne(status, 'unverified')` is not a
 * segment's to relax (spec §8.5.1).
 *
 * Here rather than in `#lib/admin-types` because the statuses are the server's
 * vocabulary and the segments are the URL's; the pills only need the names.
 */
export function statusesForSegment(
	segment: RequestSegment
): readonly AccessRequestStatus[] | undefined {
	if (segment === 'pending') return OPEN_REQUEST_STATUSES;
	if (segment === 'decided') return DECIDED_REQUEST_STATUSES;
	return undefined;
}

/**
 * What each segment pill counts.
 *
 * One grouped count, server-side, because §5.1 requires it: TanStack's faceted
 * counts exist only once JS has run, and A2 draws these numbers as part of the
 * page.
 */
export async function requestSegmentCounts(db: Db): Promise<Record<RequestSegment, number>> {
	const rows = await db
		.select({ status: accessRequest.status, count: sql<number>`count(*)::int` })
		.from(accessRequest)
		.where(ne(accessRequest.status, 'unverified'))
		.groupBy(accessRequest.status);

	// Each pill classified by the *same list its own segment queries with*, never
	// as "not the other one". `decided` was briefly `else`, which agreed with
	// `statusesForSegment` only while `ACCESS_REQUEST_STATUSES` had five members:
	// the withdrawal status §8.5.3 defers would have been counted under Decided
	// and omitted from the Decided list, and no assertion could have seen it.
	const open = new Set<string>(OPEN_REQUEST_STATUSES);
	const settled = new Set<string>(DECIDED_REQUEST_STATUSES);
	let pending = 0;
	let decided = 0;
	let all = 0;

	for (const row of rows) {
		// `all` is every row the queue lists, so a status in neither set shows up
		// under All alone — which is what the All list would do with it too.
		all += row.count;
		if (open.has(row.status)) pending += row.count;
		else if (settled.has(row.status)) decided += row.count;
	}

	return { pending, decided, all };
}

export interface OpenRequestSummary {
	count: number;
	/** Null when nothing is waiting. The tile's sub-line is its age (spec §8.1). */
	oldestAt: Date | null;
}

/**
 * What is waiting on a person, counted and dated in one statement.
 *
 * `access_request_status_idx` is `(status, created_at)`, so the count and the
 * minimum come off the same index range — the timestamp is free, and a page
 * that wants both does not pay twice.
 */
export async function openRequestSummary(db: Db): Promise<OpenRequestSummary> {
	const [row] = await db
		.select({
			count: sql<number>`count(*)::int`,
			// Read as text and constructed here, never as `sql<Date>`. A raw
			// template escapes drizzle's column type mapping, so postgres-js never
			// applies its `timestamptz` parser and the value arrives as Postgres
			// text — a `sql<Date>` annotation would simply have lied about it, and
			// `.getTime()` on the result would throw a page later.
			oldestAt: sql<string | null>`min(${accessRequest.createdAt})::text`
		})
		.from(accessRequest)
		.where(inArray(accessRequest.status, [...OPEN_REQUEST_STATUSES]));

	// `::int` in the projection, not a bare `count(*)`: `int8` arrives as a
	// string otherwise, and this is typed `number`.
	return {
		count: row?.count ?? 0,
		oldestAt: row?.oldestAt ? new Date(row.oldestAt) : null
	};
}

/** How many requests are waiting on staff, across the deployment. Live. */
export async function openRequestCount(db: Db): Promise<number> {
	return (await openRequestSummary(db)).count;
}

/**
 * Five seconds — deliberately **not** `BACKLOG_CACHE_MS`'s minute, though this
 * memo is otherwise its twin (B1 §4.2).
 *
 * The minute next door is justified by what it measures: a stuck sink is a
 * condition measured in hours, so a minute of staleness cannot mislead. A
 * request queue is not that. What this memo has to remove is the *burst* — an
 * operator clicking through six admin screens in ten seconds paying six
 * identical counts — and five seconds removes almost all of it, because that
 * is the timescale navigation happens on.
 *
 * The minute also had a consequence found by running the suite rather than by
 * reading it: the memo lives in the server process, shared by every Playwright
 * worker, and a window longer than the whole e2e run meant a count taken before
 * a spec seeded its fixture never expired. The badge's assertion passed alone
 * and failed in the suite, which is an order-dependent test — worse than a slow
 * one. Five seconds is inside a test's patience.
 *
 * Nothing writes on this and no decision hangs off it, which is what makes
 * per-replica memory safe either way.
 */
const OPEN_REQUEST_CACHE_MS = 5_000;

let openRequestCache: { at: number; value: number } | null = null;

/** Exposed for tests; production never needs to forget the badge's answer. */
export function resetOpenRequestCache(): void {
	openRequestCache = null;
}

/**
 * The badge's number. Every admin page render calls this, so it is memoised —
 * unlike `openRequestSummary`, which the Overview's tile reads live because a
 * screen about what needs attention should not headline a stale figure
 * (spec §8.1). The two can therefore disagree for up to a window on the
 * Overview itself; that is accepted, because the layout load and the page load
 * run in parallel and neither can warm the other.
 */
export async function cachedOpenRequestCount(db: Db): Promise<number> {
	const cached = openRequestCache;
	if (cached && Date.now() - cached.at < OPEN_REQUEST_CACHE_MS) return cached.value;

	const value = await openRequestCount(db);
	openRequestCache = { at: Date.now(), value };

	return value;
}

export interface ListRequestsOptions {
	/** Which statuses to list. Omitted is every status the queue shows. */
	statuses?: readonly AccessRequestStatus[];
	/** The newest `limit` rows. Omitted lists the segment entire. */
	limit?: number;
}

/**
 * The triage queue. `unverified` rows are deliberately absent: nobody has
 * proven they control that address, there is no decision staff can make about
 * one, and listing them would put unverified email in front of an operator for
 * nothing. The sweep job deletes them.
 *
 * The status filter and the limit are pushed down to SQL rather than applied by
 * a caller, so the queue and the Overview's embedded table cannot come to
 * disagree about what the queue contains — which is what
 * `OVERVIEW-RECENT-FULL-SCAN` asked for, and what A2's segments made worth
 * doing.
 */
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
			companyDomain: requester.companyDomain
		})
		.from(accessRequest)
		.innerJoin(requester, eq(accessRequest.requesterId, requester.id))
		.where(
			// `and()` drops an `undefined` operand, so the invariant this function's
			// comment is about — `unverified` is never listed — is written once
			// rather than once per branch (precedent: `auditConditions`).
			and(
				ne(accessRequest.status, 'unverified'),
				options.statuses ? inArray(accessRequest.status, [...options.statuses]) : undefined
			)
		)
		.orderBy(desc(accessRequest.createdAt));

	// Applied conditionally rather than as a default cap: the queue lists
	// everything its segment holds — its search box filters the payload — and a
	// default cap would silently truncate that. The Overview is the one caller
	// that wants the newest few.
	const rows = await (options.limit === undefined ? base : base.limit(options.limit));

	if (rows.length === 0) return [];

	// One array parameter rather than an `IN` list of one parameter per row,
	// which Postgres refuses past 65,535: the queue lists its segment entire.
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
	/** Erased: the purpose was the requester's own words and went with the rest. */
	requesterPurged: boolean;
	questionAskedAt: Date | null;
	/**
	 * What the prospect asked for. The approver may narrow or widen it, so the
	 * decision form pre-checks from these and posts whatever staff chose.
	 * `tiers`, inherited from the row type, is the tier half of the same answer.
	 */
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
			requesterPurgedAt: requester.purgedAt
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

	const { requesterPurgedAt, ...rest } = row;
	return {
		...rest,
		requesterPurged: requesterPurgedAt !== null,
		status: row.status as AccessRequestStatus,
		tiers,
		documentCount: scoped.length,
		requestedDocumentIds: scoped.map((entry) => entry.documentId)
	};
}
