import { and, asc, desc, eq, gte, inArray, sql, type SQL } from 'drizzle-orm';
import {
	accessGrant,
	accessGrantDocument,
	accessGrantGroup,
	accessGrantTier,
	accessGroup,
	accessGroupTranslation,
	accessRequest,
	accessRequestDocument,
	auditEvent,
	document,
	documentTranslation,
	ndaAcceptance,
	ndaTemplate,
	ndaTemplateTranslation,
	ndaTemplateVersion,
	requester
} from '../db/schema';
import { closedByErasure } from '../access/erasure';
import { grantStartedAt } from '../access/grants';
import { groupByKey } from '../collections';
import { getConfig } from '../config';
import type { Db } from '../db';
import { bucketOf, fillSeries } from '../db/buckets';
import { bucketStarts } from '../../time-buckets';
import type { AnalyticsWindow } from '../../analytics-types';
import type { ScopeTier } from '../../access-types';

export function windowStart(days: number, now = new Date()): Date {
	return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}

/** Two labels at least: an empty segment would match erased requesters, whose company_domain is ''. */
export const COMPANY_DOMAIN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i;

/** Deleted documents fall back to their id. `concat`, not `||`: a null would make the report throw. */
const documentName = sql<string>`coalesce(
	${documentTranslation.title},
	${document.slug},
	concat('deleted document ', ${auditEvent.meta}->>'documentId')
)`;

/** Not the title: rankings group on this, and two documents may share a title. */
const documentKey = sql<string>`coalesce(
	${document.slug},
	concat('deleted document ', ${auditEvent.meta}->>'documentId')
)`;

const titleOfDocument = () =>
	and(
		eq(documentTranslation.documentId, document.id),
		eq(documentTranslation.locale, getConfig().defaultLocale)
	);

const documentOfEvent = sql`${document.id}::text = ${auditEvent.meta}->>'documentId'`;

const DOWNLOADED = eq(auditEvent.action, 'document.downloaded');

/** The event's own tier, since the document's can change after the download. */
const GATED_DOWNLOAD = sql`${auditEvent.meta}->>'tier' <> 'public'`;

const APPROVED = sql`${accessRequest.status} = 'approved'`;

/** Needs `requester` joined. */
const DENIED = sql`(${accessRequest.status} = 'denied' AND NOT ${closedByErasure})`;

// postgres-js refuses a Date bound through a raw `sql` template.
const instant = (date: Date) => sql`${date.toISOString()}::timestamptz`;

export async function downloads(
	db: Db,
	days: AnalyticsWindow
): Promise<{ slug: string; count: number }[]> {
	return db
		.select({
			slug: documentKey,
			count: sql<number>`count(*)::int`
		})
		.from(auditEvent)
		.leftJoin(document, documentOfEvent)
		.where(and(DOWNLOADED, gte(auditEvent.at, windowStart(days))))
		.groupBy(documentKey)
		.orderBy(desc(sql`count(*)`))
		.limit(10);
}

/** A day up to 30 days, a week beyond: ninety columns are too thin to read or to point at. */
export function activityUnit(days: number): 'day' | 'week' {
	return days > 30 ? 'week' : 'day';
}

/** Per UTC bucket of the window; the first bucket holds only what the window does. */
export async function activity(db: Db, days: AnalyticsWindow, now = new Date()) {
	const since = windowStart(days, now);
	const unit = activityUnit(days);

	const [requests, downloaded] = await Promise.all([
		db
			.select({
				bucket: bucketOf(accessRequest.createdAt, unit),
				approved: sql<number>`count(*) FILTER (WHERE ${APPROVED})::int`,
				denied: sql<number>`count(*) FILTER (WHERE ${DENIED})::int`,
				open: sql<number>`count(*) FILTER (WHERE NOT ${APPROVED} AND NOT ${DENIED})::int`
			})
			.from(accessRequest)
			.leftJoin(requester, eq(accessRequest.requesterId, requester.id))
			.where(gte(accessRequest.createdAt, since))
			.groupBy(sql`1`),
		db
			.select({
				bucket: bucketOf(auditEvent.at, unit),
				gated: sql<number>`count(*) FILTER (WHERE ${GATED_DOWNLOAD})::int`,
				open: sql<number>`count(*) FILTER (WHERE NOT ${GATED_DOWNLOAD})::int`
			})
			.from(auditEvent)
			.where(and(DOWNLOADED, gte(auditEvent.at, since)))
			.groupBy(sql`1`)
	]);

	const starts = bucketStarts(since, now, unit)!;
	return {
		unit,
		requests: fillSeries(starts, requests, { approved: 0, denied: 0, open: 0 }),
		downloads: fillSeries(starts, downloaded, { gated: 0, open: 0 })
	};
}

export type Headline = {
	requests: number;
	decided: number;
	approved: number;
	medianDecisionSeconds: number | null;
	downloads: number;
};

/** The window and the window of the same length before it. */
export async function headline(
	db: Db,
	days: AnalyticsWindow,
	now = new Date()
): Promise<{ current: Headline; previous: Headline }> {
	const since = instant(windowStart(days, now));
	const before = windowStart(days * 2, now);

	const inWindow = (column: typeof accessRequest.createdAt | typeof auditEvent.at) => ({
		current: sql`${column} >= ${since}`,
		previous: sql`${column} < ${since}`
	});
	const requested = inWindow(accessRequest.createdAt);
	const downloaded = inWindow(auditEvent.at);
	const decided = sql`(${APPROVED} OR ${DENIED})`;
	const waited = sql`extract(epoch FROM ${accessRequest.decidedAt} - ${accessRequest.createdAt})`;
	const requestsIn = (period: SQL) => ({
		requests: sql<number>`count(*) FILTER (WHERE ${period})::int`,
		decided: sql<number>`count(*) FILTER (WHERE ${period} AND ${decided})::int`,
		approved: sql<number>`count(*) FILTER (WHERE ${period} AND ${APPROVED})::int`,
		medianDecisionSeconds: sql<
			number | null
		>`(percentile_cont(0.5) WITHIN GROUP (ORDER BY ${waited})
			FILTER (WHERE ${period} AND ${decided}))::float8`
	});

	const [[current], [previous], [events]] = await Promise.all([
		db
			.select(requestsIn(requested.current))
			.from(accessRequest)
			.leftJoin(requester, eq(accessRequest.requesterId, requester.id))
			.where(gte(accessRequest.createdAt, before)),
		db
			.select(requestsIn(requested.previous))
			.from(accessRequest)
			.leftJoin(requester, eq(accessRequest.requesterId, requester.id))
			.where(gte(accessRequest.createdAt, before)),
		db
			.select({
				current: sql<number>`count(*) FILTER (WHERE ${downloaded.current})::int`,
				previous: sql<number>`count(*) FILTER (WHERE ${downloaded.previous})::int`
			})
			.from(auditEvent)
			.where(and(DOWNLOADED, gte(auditEvent.at, before)))
	]);

	return {
		current: { ...current!, downloads: events?.current ?? 0 },
		previous: { ...previous!, downloads: events?.previous ?? 0 }
	};
}

/** Of the requests submitted in the window, how far each got. */
export async function funnel(
	db: Db,
	days: AnalyticsWindow
): Promise<{
	submitted: number;
	verified: number;
	approved: number;
	downloaded: number;
}> {
	const [row] = await db
		.select({
			submitted: sql<number>`count(*)::int`,
			verified: sql<number>`count(*) FILTER (WHERE ${accessRequest.status} <> 'unverified')::int`,
			approved: sql<number>`count(*) FILTER (WHERE ${APPROVED})::int`,
			// `actor_type` too: ids are only unique per actor type, and the index leads with it.
			downloaded: sql<number>`count(*) FILTER (WHERE ${APPROVED} AND EXISTS (
				SELECT 1 FROM ${auditEvent}
				WHERE ${auditEvent.actorType} = 'requester'
					AND ${auditEvent.actorId} = ${accessRequest.requesterId}::text
					AND ${DOWNLOADED}
					AND ${GATED_DOWNLOAD}
					AND ${auditEvent.at} >= ${accessRequest.decidedAt}
			))::int`
		})
		.from(accessRequest)
		.where(gte(accessRequest.createdAt, windowStart(days)));

	return row ?? { submitted: 0, verified: 0, approved: 0, downloaded: 0 };
}

/** Upper bounds in seconds; the last bin is everything slower. */
export const DECISION_BINS = [3600, 4 * 3600, 86_400, 3 * 86_400, 7 * 86_400] as const;

/** How long the window's decided requests waited from submission, and who decided them. */
export async function decisions(
	db: Db,
	days: AnalyticsWindow
): Promise<{ bins: number[]; byRule: number; byStaff: number }> {
	const waited = sql`extract(epoch FROM ${accessRequest.decidedAt} - ${accessRequest.createdAt})`;
	const rows = await db
		.select({
			bin: sql<number>`width_bucket(${waited}, ARRAY[${sql.raw(DECISION_BINS.join(', '))}]::numeric[])`,
			// Null on a decided request means a rule decided it.
			byRule: sql<number>`count(*) FILTER (WHERE ${accessRequest.decidedByStaffId} IS NULL)::int`,
			count: sql<number>`count(*)::int`
		})
		.from(accessRequest)
		.leftJoin(requester, eq(accessRequest.requesterId, requester.id))
		.where(
			and(
				gte(accessRequest.createdAt, windowStart(days)),
				sql`${accessRequest.decidedAt} IS NOT NULL`,
				sql`(${APPROVED} OR ${DENIED})`
			)
		)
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

/** Requests by UTC weekday (Monday first) and hour of submission. */
export async function arrivals(db: Db, days: AnalyticsWindow): Promise<number[][]> {
	const local = sql`${accessRequest.createdAt} AT TIME ZONE 'UTC'`;
	const rows = await db
		.select({
			weekday: sql<number>`extract(isodow FROM ${local})::int`,
			hour: sql<number>`extract(hour FROM ${local})::int`,
			count: sql<number>`count(*)::int`
		})
		.from(accessRequest)
		.where(gte(accessRequest.createdAt, windowStart(days)))
		.groupBy(sql`1`, sql`2`);

	const grid = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0));
	for (const row of rows) grid[row.weekday - 1]![row.hour] = row.count;
	return grid;
}

/** Grants that began and grants that were revoked or lapsed, per bucket of the window. */
export async function grantFlow(db: Db, days: AnalyticsWindow, now = new Date()) {
	const since = windowStart(days, now);
	const unit = activityUnit(days);
	const sinceText = instant(since);
	const nowText = instant(now);
	// Revoked wins: a revoked grant's `expires_at` is a day it never reached.
	const endedAt = sql`coalesce(${accessGrant.revokedAt}, ${accessGrant.expiresAt})`;

	const [started, ended] = await Promise.all([
		db
			.select({ bucket: bucketOf(grantStartedAt, unit), count: sql<number>`count(*)::int` })
			.from(accessGrant)
			.where(sql`${grantStartedAt} >= ${sinceText}`)
			.groupBy(sql`1`),
		db
			.select({
				bucket: bucketOf(endedAt, unit),
				count: sql<number>`count(*)::int`
			})
			.from(accessGrant)
			.where(
				sql`${grantStartedAt} IS NOT NULL AND ${endedAt} >= ${sinceText} AND ${endedAt} <= ${nowText}`
			)
			.groupBy(sql`1`)
	]);

	const endedBy = new Map(ended.map((row) => [row.bucket, row.count]));
	const starts = bucketStarts(since, now, unit)!;
	return {
		buckets: fillSeries(starts, started, { count: 0 }).map(({ start, count }) => ({
			start,
			started: count,
			ended: endedBy.get(start) ?? 0
		}))
	};
}

export async function demand(
	db: Db,
	days: AnalyticsWindow
): Promise<{ slug: string; requests: number }[]> {
	const since = windowStart(days);

	return (
		db
			// Not the title: the page keys on this, and two documents may share a title.
			.select({ slug: document.slug, requests: sql<number>`count(*)::int` })
			.from(accessRequestDocument)
			.innerJoin(accessRequest, eq(accessRequest.id, accessRequestDocument.requestId))
			.innerJoin(document, eq(document.id, accessRequestDocument.documentId))
			.where(gte(accessRequest.createdAt, since))
			.groupBy(document.slug)
			.orderBy(desc(sql`count(*)`))
			.limit(10)
	);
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

export async function companies(
	db: Db,
	days: AnalyticsWindow
): Promise<{ domain: string; requests: number; downloads: number }[]> {
	const since = windowStart(days);

	return db
		.select({
			domain: requester.companyDomain,
			requests: sql<number>`count(DISTINCT ${accessRequest.id})::int`,
			downloads: sql<number>`count(DISTINCT ${auditEvent.id})::int`
		})
		.from(requester)
		.leftJoin(
			accessRequest,
			and(eq(accessRequest.requesterId, requester.id), gte(accessRequest.createdAt, since))
		)
		.leftJoin(
			auditEvent,
			and(
				// `actor_type` too: ids are only unique per actor type, and the index leads with it.
				eq(auditEvent.actorType, 'requester'),
				eq(auditEvent.actorId, sql`${requester.id}::text`),
				eq(auditEvent.action, 'document.downloaded'),
				gte(auditEvent.at, since)
			)
		)
		.where(sql`${requester.companyDomain} <> ''`)
		.groupBy(requester.companyDomain)
		.orderBy(desc(sql`count(DISTINCT ${accessRequest.id}) + count(DISTINCT ${auditEvent.id})`))
		.limit(20);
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
