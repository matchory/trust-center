import { and, asc, desc, eq, inArray, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import {
	accessGrant,
	accessGrantDocument,
	accessGrantGroup,
	accessGrantTier,
	accessGroup,
	accessGroupTranslation,
	accessRequest,
	accessRequestDocument,
	accessRequestTier,
	auditEvent,
	document,
	documentTranslation,
	domainLabel,
	label,
	ndaAcceptance,
	ndaTemplate,
	ndaTemplateTranslation,
	ndaTemplateVersion,
	requester
} from '../db/schema';
import { closedByErasure } from '../access/erasure';
import { grantCoversDocument } from '../access/coverage';
import { grantStartedAt } from '../access/grant-state';
import { groupByKey } from '../collections';
import { getConfig } from '../config';
import type { Db } from '../db';
import { pgErrorCode } from '../db/errors';
import { bucketStarts } from '../../time-buckets';
import {
	dayIn,
	daysBetween,
	DEFAULT_TIMEZONE,
	DEFAULT_WINDOW,
	parseInsightParams,
	type InsightFilters,
	type InsightQuery
} from '../../insights';
import type { ScopeTier } from '../../access-types';

export { COMPANY_DOMAIN } from '../../insights';

const DAY_MS = 24 * 60 * 60 * 1000;

export function windowStart(days: number, now = new Date()): Date {
	return new Date(now.getTime() - days * DAY_MS);
}

export type InsightUnit = 'day' | 'week' | 'month';

/** What a metric counts: a span of time, the timezone its days are cut in, and the filters. */
export type InsightScope = InsightFilters & {
	since: Date;
	until: Date;
	/** False for a window that ends now: a row written while the page loads still counts. */
	bounded: boolean;
	/** The calendar days asked for, when the span is not a rolling window. */
	range: { from: string; to: string } | null;
	days: number;
	unit: InsightUnit;
	timezone: string;
};

/** A day up to a month, a week up to half a year: more columns are too thin to read or to point at. */
export function scopeUnit(days: number): InsightUnit {
	if (days > 183) return 'month';
	return days > 31 ? 'week' : 'day';
}

// postgres-js refuses a Date bound through a raw `sql` template.
const instant = (date: Date) => sql`${date.toISOString()}::timestamptz`;

function filtersOf(query: InsightFilters): InsightFilters {
	return {
		company: query.company,
		documentId: query.documentId,
		tier: query.tier,
		label: query.label
	};
}

/** Postgres turns the days into instants, so a day begins where its buckets do. */
export async function spanOf(
	db: Db,
	range: { from: string; to: string },
	timezone: string
): Promise<{ since: Date; until: Date }> {
	const [row] = await db.execute<{ since: number; until: number }>(sql`
		SELECT
			extract(epoch FROM (${range.from}::date::timestamp AT TIME ZONE ${timezone}))::float8 AS since,
			extract(epoch FROM ((${range.to}::date + 1)::timestamp AT TIME ZONE ${timezone}))::float8 AS until
	`);
	return { since: new Date(Number(row!.since) * 1000), until: new Date(Number(row!.until) * 1000) };
}

/** Postgres has a timezone database of its own: a name that only the runtime knows becomes UTC. */
export async function knownTimeZone(db: Db, timezone: string): Promise<string> {
	if (timezone === DEFAULT_TIMEZONE) return timezone;
	try {
		await db.execute(sql`SELECT now() AT TIME ZONE ${timezone}`);
		return timezone;
	} catch (cause) {
		if (pgErrorCode(cause) === '22023') return DEFAULT_TIMEZONE;
		throw cause;
	}
}

export async function insightParamsFrom(db: Db, params: URLSearchParams) {
	const { query, compare } = parseInsightParams(params);
	return { query: { ...query, timezone: await knownTimeZone(db, query.timezone) }, compare };
}

export async function resolveScope(
	db: Db,
	query: InsightQuery,
	now = new Date()
): Promise<InsightScope> {
	const base = { ...filtersOf(query), timezone: query.timezone };
	if (query.from && query.to) {
		const range = { from: query.from, to: query.to };
		const days = daysBetween(range.from, range.to);
		return {
			...base,
			...(await spanOf(db, range, query.timezone)),
			bounded: true,
			range,
			days,
			unit: scopeUnit(days)
		};
	}
	const days = query.window ?? DEFAULT_WINDOW;
	return {
		...base,
		since: windowStart(days, now),
		until: now,
		bounded: false,
		range: null,
		days,
		unit: scopeUnit(days)
	};
}

const shiftDay = (day: string, days: number) =>
	new Date(Date.parse(`${day}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** The span of the same length that ends where this one begins. */
export async function previousScope(db: Db, scope: InsightScope): Promise<InsightScope> {
	if (scope.range) {
		const range = {
			from: shiftDay(scope.range.from, -scope.days),
			to: shiftDay(scope.range.from, -1)
		};
		return { ...scope, ...(await spanOf(db, range, scope.timezone)), range };
	}
	return {
		...scope,
		since: new Date(2 * scope.since.getTime() - scope.until.getTime()),
		until: scope.since,
		bounded: true
	};
}

export function within(column: AnyColumn | SQL, scope: InsightScope): SQL {
	return scope.bounded
		? sql`(${column} >= ${instant(scope.since)} AND ${column} < ${instant(scope.until)})`
		: sql`${column} >= ${instant(scope.since)}`;
}

const UNITS: Record<InsightUnit, SQL> = {
	day: sql.raw(`'day'`),
	week: sql.raw(`'week'`),
	month: sql.raw(`'month'`)
};

/** The bucket's first calendar day in the scope's timezone, as `YYYY-MM-DD`. */
export function bucketOf(column: AnyColumn | SQL, scope: InsightScope) {
	return sql<string>`to_char(date_trunc(${UNITS[scope.unit]}, ${column} AT TIME ZONE ${scope.timezone}), 'YYYY-MM-DD')`;
}

/** Every bucket of the scope; the first and last hold only what the span does. */
export function scopeBuckets(scope: InsightScope): string[] {
	const first = scope.range?.from ?? dayIn(scope.since, scope.timezone);
	const last = scope.range?.to ?? dayIn(scope.until, scope.timezone);
	return bucketStarts(
		new Date(`${first}T00:00:00Z`),
		new Date(`${last}T00:00:00Z`),
		scope.unit
	)!.map((start) => start.toISOString().slice(0, 10));
}

function fill<T extends object>(
	scope: InsightScope,
	rows: (T & { bucket: string })[],
	zero: T
): ({ start: string } & T)[] {
	const byBucket = new Map(rows.map(({ bucket, ...rest }) => [bucket, rest as unknown as T]));
	return scopeBuckets(scope).map((start) => ({ start, ...(byBucket.get(start) ?? zero) }));
}

/** A bare domain does not carry its wildcard's label, as in the access rules. */
const carriesLabel = (key: string) => sql`EXISTS (
	SELECT 1 FROM ${domainLabel}
	JOIN ${label} ON ${label.id} = ${domainLabel.labelId}
	WHERE ${label.key} = ${key}
		AND (
			${domainLabel.pattern} = ${requester.companyDomain}
			OR (
				left(${domainLabel.pattern}, 2) = '*.'
				AND length(${requester.companyDomain}) > length(${domainLabel.pattern}) - 1
				AND right(${requester.companyDomain}, length(${domainLabel.pattern}) - 1)
					= substr(${domainLabel.pattern}, 2)
			)
		)
)`;

/** Conditions on a `requester` row in reach. */
function requesterIs(scope: InsightFilters): SQL | undefined {
	return and(
		scope.company === undefined ? undefined : eq(requester.companyDomain, scope.company),
		scope.label === undefined ? undefined : carriesLabel(scope.label)
	);
}

function requesterOf(scope: InsightFilters, id: SQL): SQL | undefined {
	const who = requesterIs(scope);
	return who && sql`EXISTS (SELECT 1 FROM ${requester} WHERE ${id} AND ${who})`;
}

/**
 * Which requests the filters keep. A request is at a tier when it asked for the whole tier or for
 * a document that is at that tier today.
 */
export function requestFilters(scope: InsightFilters): SQL | undefined {
	return and(
		requesterOf(scope, sql`${requester.id} = ${accessRequest.requesterId}`),
		scope.documentId === undefined
			? undefined
			: sql`EXISTS (
				SELECT 1 FROM ${accessRequestDocument}
				WHERE ${accessRequestDocument.requestId} = ${accessRequest.id}
					AND ${accessRequestDocument.documentId} = ${scope.documentId}
			)`,
		scope.tier === undefined
			? undefined
			: sql`(EXISTS (
				SELECT 1 FROM ${accessRequestTier}
				WHERE ${accessRequestTier.requestId} = ${accessRequest.id}
					AND ${accessRequestTier.tier} = ${scope.tier}
			) OR EXISTS (
				SELECT 1 FROM ${accessRequestDocument}
				JOIN ${document} ON ${document.id} = ${accessRequestDocument.documentId}
				WHERE ${accessRequestDocument.requestId} = ${accessRequest.id}
					AND ${document.tier} = ${scope.tier}
			))`
	);
}

export const DOWNLOADED = eq(auditEvent.action, 'document.downloaded');

/** The event's own tier, since the document's can change after the download. */
const GATED_DOWNLOAD = sql`${auditEvent.meta}->>'tier' <> 'public'`;

/** Which downloads the filters keep. A public download has no requester, so no company or label. */
export function downloadFilters(scope: InsightFilters): SQL | undefined {
	const who = requesterOf(scope, sql`${requester.id}::text = ${auditEvent.actorId}`);
	return and(
		// `actor_type` too: ids are only unique per actor type, and the index leads with it.
		who && sql`(${auditEvent.actorType} = 'requester' AND ${who})`,
		scope.documentId === undefined
			? undefined
			: sql`${auditEvent.meta}->>'documentId' = ${scope.documentId}`,
		scope.tier === undefined ? undefined : sql`${auditEvent.meta}->>'tier' = ${scope.tier}`
	);
}

/** Which grants the filters keep: by document, every grant that covers it today. */
function grantFilters(scope: InsightFilters): SQL | undefined {
	return and(
		requesterOf(scope, sql`${requester.id} = ${accessGrant.requesterId}`),
		scope.documentId === undefined
			? undefined
			: sql`EXISTS (
				SELECT 1 FROM ${document}
				WHERE ${document.id} = ${scope.documentId} AND ${grantCoversDocument()}
			)`,
		scope.tier === undefined
			? undefined
			: sql`EXISTS (
				SELECT 1 FROM ${accessGrantTier}
				WHERE ${accessGrantTier.grantId} = ${accessGrant.id}
					AND ${accessGrantTier.tier} = ${scope.tier}
			)`
	);
}

const requestsIn = (scope: InsightScope) =>
	and(within(accessRequest.createdAt, scope), requestFilters(scope));

const downloadsIn = (scope: InsightScope) =>
	and(DOWNLOADED, within(auditEvent.at, scope), downloadFilters(scope));

/** Deleted documents fall back to their id. `concat`, not `||`: a null would make the report throw. */
const documentName = sql<string>`coalesce(
	${documentTranslation.title},
	${document.slug},
	concat('deleted document ', ${auditEvent.meta}->>'documentId')
)`;

const titleOfDocument = () =>
	and(
		eq(documentTranslation.documentId, document.id),
		eq(documentTranslation.locale, getConfig().defaultLocale)
	);

const documentOfEvent = sql`${document.id}::text = ${auditEvent.meta}->>'documentId'`;

export const APPROVED = sql`${accessRequest.status} = 'approved'`;

/** Needs `requester` joined. */
export const DENIED = sql`(${accessRequest.status} = 'denied' AND NOT ${closedByErasure})`;

/** Seconds from submission to the decision. */
export const WAITED = sql`extract(epoch FROM ${accessRequest.decidedAt} - ${accessRequest.createdAt})`;

/** Needs the request approved: a gated download by its requester after the decision. */
export const DOWNLOADED_AFTER = sql`EXISTS (
	SELECT 1 FROM ${auditEvent}
	WHERE ${auditEvent.actorType} = 'requester'
		AND ${auditEvent.actorId} = ${accessRequest.requesterId}::text
		AND ${DOWNLOADED}
		AND ${GATED_DOWNLOAD}
		AND ${auditEvent.at} >= ${accessRequest.decidedAt}
)`;

export type RankedDocument = {
	documentId: string;
	/** Null once the document is deleted. */
	slug: string | null;
	title: string | null;
	count: number;
};

/** The title in `locale`, or in the default one. */
async function titled(
	db: Db,
	rows: { documentId: string; slug: string | null; count: number }[],
	locale: string
): Promise<RankedDocument[]> {
	const { defaultLocale } = getConfig();
	const ids = rows.filter((row) => row.slug !== null).map((row) => row.documentId);
	const titles =
		ids.length === 0
			? []
			: await db
					.select({
						documentId: documentTranslation.documentId,
						locale: documentTranslation.locale,
						title: documentTranslation.title
					})
					.from(documentTranslation)
					.where(
						and(
							inArray(documentTranslation.documentId, ids),
							inArray(documentTranslation.locale, [locale, defaultLocale])
						)
					);
	const title = (id: string, in_: string) =>
		titles.find((row) => row.documentId === id && row.locale === in_)?.title;
	return rows.map((row) => ({
		...row,
		title: title(row.documentId, locale) ?? title(row.documentId, defaultLocale) ?? null
	}));
}

/** The documents downloaded most, public downloads included. */
export async function downloads(
	db: Db,
	scope: InsightScope,
	options: { limit?: number; locale?: string } = {}
): Promise<RankedDocument[]> {
	const documentId = sql<string>`${auditEvent.meta}->>'documentId'`;
	const rows = await db
		.select({ documentId, slug: document.slug, count: sql<number>`count(*)::int` })
		.from(auditEvent)
		.leftJoin(document, documentOfEvent)
		.where(and(downloadsIn(scope), sql`${documentId} IS NOT NULL`))
		.groupBy(documentId, document.slug)
		.orderBy(desc(sql`count(*)`), asc(documentId))
		.limit(options.limit ?? 10);
	return titled(db, rows, options.locale ?? getConfig().defaultLocale);
}

/** Per bucket of the scope: requests by where they stand today, downloads by the tier they had. */
export async function activity(db: Db, scope: InsightScope) {
	const [requests, downloaded] = await Promise.all([
		db
			.select({
				bucket: bucketOf(accessRequest.createdAt, scope),
				approved: sql<number>`count(*) FILTER (WHERE ${APPROVED})::int`,
				denied: sql<number>`count(*) FILTER (WHERE ${DENIED})::int`,
				open: sql<number>`count(*) FILTER (WHERE NOT ${APPROVED} AND NOT ${DENIED})::int`
			})
			.from(accessRequest)
			.leftJoin(requester, eq(accessRequest.requesterId, requester.id))
			.where(requestsIn(scope))
			.groupBy(sql`1`),
		db
			.select({
				bucket: bucketOf(auditEvent.at, scope),
				gated: sql<number>`count(*) FILTER (WHERE ${GATED_DOWNLOAD})::int`,
				public: sql<number>`count(*) FILTER (WHERE NOT ${GATED_DOWNLOAD})::int`
			})
			.from(auditEvent)
			.where(downloadsIn(scope))
			.groupBy(sql`1`)
	]);

	return {
		unit: scope.unit,
		requests: fill(scope, requests, { approved: 0, denied: 0, open: 0 }),
		downloads: fill(scope, downloaded, { gated: 0, public: 0 })
	};
}

export type Headline = {
	requests: number;
	decided: number;
	approved: number;
	medianDecisionSeconds: number | null;
	downloads: number;
};

export async function headline(db: Db, scope: InsightScope): Promise<Headline> {
	const decided = sql`(${APPROVED} OR ${DENIED})`;

	const [[requests], [events]] = await Promise.all([
		db
			.select({
				requests: sql<number>`count(*)::int`,
				decided: sql<number>`count(*) FILTER (WHERE ${decided})::int`,
				approved: sql<number>`count(*) FILTER (WHERE ${APPROVED})::int`,
				medianDecisionSeconds: sql<
					number | null
				>`(percentile_cont(0.5) WITHIN GROUP (ORDER BY ${WAITED}) FILTER (WHERE ${decided}))::float8`
			})
			.from(accessRequest)
			.leftJoin(requester, eq(accessRequest.requesterId, requester.id))
			.where(requestsIn(scope)),
		db
			.select({ count: sql<number>`count(*)::int` })
			.from(auditEvent)
			.where(downloadsIn(scope))
	]);

	return { ...requests!, downloads: events?.count ?? 0 };
}

/** `verified` is null under a filter: which of the deleted requests it keeps is not known. */
export type Funnel = {
	submitted: number;
	verified: number | null;
	approved: number;
	downloaded: number;
};

const isFiltered = (scope: InsightFilters) =>
	[scope.company, scope.documentId, scope.tier, scope.label].some((value) => value !== undefined);

/** Unconfirmed requests the sweep deleted. The cast waits for the action: other subjects vary. */
const deletedIn = (scope: InsightScope) => sql`(
	SELECT count(*) FROM ${auditEvent}
	WHERE ${auditEvent.action} = 'access_request.submitted'
		AND ${within(auditEvent.at, scope)}
		AND NOT EXISTS (
			SELECT 1 FROM ${accessRequest}
			WHERE ${accessRequest.id} = CASE WHEN ${auditEvent.action} = 'access_request.submitted'
				THEN ${auditEvent.subjectId}::uuid END
		)
)`;

/** Of the requests submitted in the scope, how far each got. */
export async function funnel(db: Db, scope: InsightScope): Promise<Funnel> {
	const filtered = isFiltered(scope);
	const [row] = await db
		.select({
			submitted: filtered
				? sql<number>`count(*)::int`
				: sql<number>`(count(*) + ${deletedIn(scope)})::int`,
			verified: filtered
				? sql<null>`NULL`
				: sql<number>`count(*) FILTER (WHERE ${accessRequest.status} <> 'unverified')::int`,
			approved: sql<number>`count(*) FILTER (WHERE ${APPROVED})::int`,
			downloaded: sql<number>`count(*) FILTER (WHERE ${APPROVED} AND ${DOWNLOADED_AFTER})::int`
		})
		.from(accessRequest)
		.where(requestsIn(scope));

	return row!;
}

/** Upper bounds in seconds; the last bin is everything slower. */
export const DECISION_BINS = [3600, 4 * 3600, 86_400, 3 * 86_400, 7 * 86_400] as const;

export const DECISION_BIN = sql<number>`width_bucket(${WAITED}, ARRAY[${sql.raw(DECISION_BINS.join(', '))}]::numeric[])`;

/** Needs `requester` joined. */
export const DECIDED = sql`(${accessRequest.decidedAt} IS NOT NULL AND (${APPROVED} OR ${DENIED}))`;

/** How long the scope's decided requests waited from submission, and who decided them. */
export async function decisions(
	db: Db,
	scope: InsightScope
): Promise<{ bins: number[]; byRule: number; byStaff: number }> {
	const rows = await db
		.select({
			bin: DECISION_BIN,
			// Null on a decided request means a rule decided it.
			byRule: sql<number>`count(*) FILTER (WHERE ${accessRequest.decidedByStaffId} IS NULL)::int`,
			count: sql<number>`count(*)::int`
		})
		.from(accessRequest)
		.leftJoin(requester, eq(accessRequest.requesterId, requester.id))
		.where(and(requestsIn(scope), DECIDED))
		.groupBy(sql`1`);

	const bins = Array.from({ length: DECISION_BINS.length + 1 }, () => 0);
	let byRule = 0;
	let total = 0;
	for (const row of rows) {
		bins[row.bin] = row.count;
		byRule += row.byRule;
		total += row.count;
	}
	return { bins, byRule, byStaff: total - byRule };
}

/** The weekday (1 is Monday) and hour a request was submitted at, in a timezone. */
export function arrivalOf(timezone: string) {
	const local = sql`${accessRequest.createdAt} AT TIME ZONE ${timezone}`;
	return {
		weekday: sql<number>`extract(isodow FROM ${local})::int`,
		hour: sql<number>`extract(hour FROM ${local})::int`
	};
}

/** Requests by weekday (Monday first) and hour of submission, in the scope's timezone. */
export async function arrivals(db: Db, scope: InsightScope): Promise<number[][]> {
	const rows = await db
		.select({ ...arrivalOf(scope.timezone), count: sql<number>`count(*)::int` })
		.from(accessRequest)
		.where(requestsIn(scope))
		.groupBy(sql`1`, sql`2`);

	const grid = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0));
	for (const row of rows) grid[row.weekday - 1]![row.hour] = row.count;
	return grid;
}

/** Grants whose access began, and those of them that were revoked or lapsed, per bucket. */
export async function grantFlow(db: Db, scope: InsightScope, now = new Date()) {
	// Revoked wins: a revoked grant's `expires_at` is a day it never reached.
	const endedAt = sql`coalesce(${accessGrant.revokedAt}, ${accessGrant.expiresAt})`;
	const kept = grantFilters(scope);

	const [started, ended] = await Promise.all([
		db
			.select({ bucket: bucketOf(grantStartedAt, scope), count: sql<number>`count(*)::int` })
			.from(accessGrant)
			.where(and(within(grantStartedAt, scope), kept))
			.groupBy(sql`1`),
		db
			.select({ bucket: bucketOf(endedAt, scope), count: sql<number>`count(*)::int` })
			.from(accessGrant)
			.where(
				and(
					sql`${grantStartedAt} IS NOT NULL`,
					sql`${endedAt} >= ${instant(scope.since)}`,
					// An expiry still ahead has not ended anything.
					sql`${endedAt} < ${instant(scope.bounded && scope.until < now ? scope.until : now)}`,
					kept
				)
			)
			.groupBy(sql`1`)
	]);

	const endedBy = new Map(ended.map((row) => [row.bucket, row.count]));
	return {
		unit: scope.unit,
		buckets: fill(scope, started, { count: 0 }).map(({ start, count }) => ({
			start,
			started: count,
			ended: endedBy.get(start) ?? 0
		}))
	};
}

/** The documents asked for by name most; a request for a whole tier names none. */
export async function demand(
	db: Db,
	scope: InsightScope,
	options: { limit?: number; locale?: string } = {}
): Promise<RankedDocument[]> {
	const rows = await db
		.select({
			documentId: document.id,
			slug: sql<string | null>`${document.slug}`,
			count: sql<number>`count(*)::int`
		})
		.from(accessRequestDocument)
		.innerJoin(accessRequest, eq(accessRequest.id, accessRequestDocument.requestId))
		.innerJoin(document, eq(document.id, accessRequestDocument.documentId))
		.where(
			and(
				requestsIn(scope),
				scope.documentId === undefined ? undefined : eq(document.id, scope.documentId)
			)
		)
		.groupBy(document.id)
		.orderBy(desc(sql`count(*)`), asc(document.id))
		.limit(options.limit ?? 10);
	return titled(db, rows, options.locale ?? getConfig().defaultLocale);
}

export type CompanyDetail = {
	domain: string;
	requesters: { id: string; name: string; email: string; firstSeenAt: Date }[];
	grants: {
		id: string;
		grantedAt: Date;
		expiresAt: Date | null;
		acceptanceDueAt: Date | null;
		revokedAt: Date | null;
		tiers: ScopeTier[];
		groupSlugs: string[];
		documentCount: number;
	}[];
	acceptances: {
		id: string;
		acceptedAt: Date;
		typedName: string;
		templateSlug: string;
		version: number;
		templateSha256: string;
	}[];
	downloads: {
		slug: string;
		documentId: string;
		at: Date;
		version: number | null;
		requesterId: string;
		requesterName: string;
	}[];
};

/** The company domains with the most requests and downloads; erased requesters have none. */
export async function companies(
	db: Db,
	scope: InsightScope,
	options: { limit?: number } = {}
): Promise<{ domain: string; requests: number; downloads: number }[]> {
	const { company, label: labelled, ...content } = filtersOf(scope);

	return db
		.select({
			domain: requester.companyDomain,
			requests: sql<number>`count(DISTINCT ${accessRequest.id})::int`,
			downloads: sql<number>`count(DISTINCT ${auditEvent.id})::int`
		})
		.from(requester)
		.leftJoin(
			accessRequest,
			and(
				eq(accessRequest.requesterId, requester.id),
				within(accessRequest.createdAt, scope),
				requestFilters(content)
			)
		)
		.leftJoin(
			auditEvent,
			and(
				// `actor_type` too: ids are only unique per actor type, and the index leads with it.
				eq(auditEvent.actorType, 'requester'),
				eq(auditEvent.actorId, sql`${requester.id}::text`),
				DOWNLOADED,
				within(auditEvent.at, scope),
				downloadFilters(content)
			)
		)
		.where(and(sql`${requester.companyDomain} <> ''`, requesterIs({ company, label: labelled })))
		.groupBy(requester.companyDomain)
		.having(sql`count(${accessRequest.id}) + count(${auditEvent.id}) > 0`)
		.orderBy(
			desc(sql`count(DISTINCT ${accessRequest.id}) + count(DISTINCT ${auditEvent.id})`),
			asc(requester.companyDomain)
		)
		.limit(options.limit ?? 20);
}

export async function companyDetail(db: Db, domain: string): Promise<CompanyDetail> {
	// Every erased requester has company_domain '': no report may be assembled about them.
	if (domain === '') return { domain, requesters: [], grants: [], acceptances: [], downloads: [] };

	const requesters = await db
		.select({
			id: requester.id,
			name: requester.name,
			email: requester.email,
			firstSeenAt: requester.firstSeenAt
		})
		.from(requester)
		.where(eq(requester.companyDomain, domain))
		.orderBy(requester.firstSeenAt);

	const ids = requesters.map((row) => row.id);
	if (ids.length === 0)
		return { domain, requesters: [], grants: [], acceptances: [], downloads: [] };

	const [grantRows, rows, acceptances] = await Promise.all([
		db
			.select({
				id: accessGrant.id,
				grantedAt: accessGrant.grantedAt,
				expiresAt: accessGrant.expiresAt,
				acceptanceDueAt: accessGrant.acceptanceDueAt,
				revokedAt: accessGrant.revokedAt
			})
			.from(accessGrant)
			.where(inArray(accessGrant.requesterId, ids))
			.orderBy(desc(accessGrant.grantedAt)),

		db
			.select({
				slug: documentName,
				documentId: sql<string>`${auditEvent.meta}->>'documentId'`,
				at: auditEvent.at,
				version: sql<number | null>`(${auditEvent.meta}->>'version')::int`,
				requesterId: sql<string>`${auditEvent.actorId}`
			})
			.from(auditEvent)
			.leftJoin(document, documentOfEvent)
			.leftJoin(documentTranslation, titleOfDocument())
			.where(
				and(
					eq(auditEvent.action, 'document.downloaded'),
					eq(auditEvent.actorType, 'requester'),
					inArray(auditEvent.actorId, ids)
				)
			)
			.orderBy(desc(auditEvent.at)),

		// By requester id, never by `nda_acceptance.company_domain`: a purge leaves that column standing,
		// so filtering on it would put an erased person back into the report.
		db
			.select({
				id: ndaAcceptance.id,
				acceptedAt: ndaAcceptance.acceptedAt,
				typedName: ndaAcceptance.typedName,
				templateSlug: sql<string>`coalesce(${ndaTemplateTranslation.name}, ${ndaTemplate.slug})`,
				version: ndaTemplateVersion.version,
				templateSha256: ndaAcceptance.templateSha256
			})
			.from(ndaAcceptance)
			.innerJoin(ndaTemplateVersion, eq(ndaTemplateVersion.id, ndaAcceptance.versionId))
			.innerJoin(ndaTemplate, eq(ndaTemplate.id, ndaTemplateVersion.templateId))
			.leftJoin(
				ndaTemplateTranslation,
				and(
					eq(ndaTemplateTranslation.templateId, ndaTemplate.id),
					eq(ndaTemplateTranslation.locale, getConfig().defaultLocale)
				)
			)
			.where(inArray(ndaAcceptance.requesterId, ids))
			.orderBy(desc(ndaAcceptance.acceptedAt))
	]);

	const grantIds = grantRows.map((grant) => grant.id);
	const [tierRows, groupRows, documentRows] = await Promise.all([
		db
			.select({ grantId: accessGrantTier.grantId, tier: accessGrantTier.tier })
			.from(accessGrantTier)
			.where(inArray(accessGrantTier.grantId, grantIds))
			.orderBy(asc(accessGrantTier.tier)),
		db
			.select({
				grantId: accessGrantGroup.grantId,
				slug: sql<string>`coalesce(${accessGroupTranslation.name}, ${accessGroup.slug})`
			})
			.from(accessGrantGroup)
			.innerJoin(accessGroup, eq(accessGroup.id, accessGrantGroup.groupId))
			.leftJoin(
				accessGroupTranslation,
				and(
					eq(accessGroupTranslation.groupId, accessGroup.id),
					eq(accessGroupTranslation.locale, getConfig().defaultLocale)
				)
			)
			.where(inArray(accessGrantGroup.grantId, grantIds))
			.orderBy(asc(sql`coalesce(${accessGroupTranslation.name}, ${accessGroup.slug})`)),
		db
			.select({ grantId: accessGrantDocument.grantId, count: sql<number>`count(*)::int` })
			.from(accessGrantDocument)
			.where(inArray(accessGrantDocument.grantId, grantIds))
			.groupBy(accessGrantDocument.grantId)
	]);

	const tiersByGrant = groupByKey(tierRows, (row) => row.grantId);
	const groupsByGrant = groupByKey(groupRows, (row) => row.grantId);
	const documentsByGrant = new Map(documentRows.map((row) => [row.grantId, row.count]));

	const grants = grantRows.map((grant) => ({
		...grant,
		tiers: (tiersByGrant.get(grant.id) ?? []).map((row) => row.tier as ScopeTier),
		groupSlugs: (groupsByGrant.get(grant.id) ?? []).map((row) => row.slug),
		documentCount: documentsByGrant.get(grant.id) ?? 0
	}));

	const nameById = new Map(requesters.map((r) => [r.id, r.name]));
	const downloads = rows.map((row) => ({ ...row, requesterName: nameById.get(row.requesterId)! }));

	return { domain, requesters, grants, acceptances, downloads };
}
