import { and, asc, desc, eq, gte, inArray, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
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
import { groupByKey } from '../collections';
import { getConfig } from '../config';
import type { Db } from '../db';
import { bucketOf, fillBuckets } from '../db/buckets';
import { bucketStarts } from '../../time-buckets';
import type { AnalyticsWindow } from '../../analytics-types';
import type { ScopeTier } from '../../access-types';

export function windowStart(days: AnalyticsWindow, now = new Date()): Date {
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

export async function downloads(
	db: Db,
	days: AnalyticsWindow
): Promise<{ publicCount: number; gatedCount: number; top: { slug: string; count: number }[] }> {
	const since = windowStart(days);

	const [[totals], top] = await Promise.all([
		// The event's own tier, since the document's can change after the download.
		db
			.select({
				publicCount: sql<number>`count(*) FILTER (WHERE ${auditEvent.meta}->>'tier' = 'public')::int`,
				gatedCount: sql<number>`count(*) FILTER (WHERE ${auditEvent.meta}->>'tier' <> 'public')::int`
			})
			.from(auditEvent)
			.where(and(eq(auditEvent.action, 'document.downloaded'), gte(auditEvent.at, since))),

		db
			.select({
				slug: documentKey,
				count: sql<number>`count(*)::int`
			})
			.from(auditEvent)
			.leftJoin(document, documentOfEvent)
			.where(and(eq(auditEvent.action, 'document.downloaded'), gte(auditEvent.at, since)))
			.groupBy(documentKey)
			.orderBy(desc(sql`count(*)`))
			.limit(10)
	]);

	return {
		publicCount: totals?.publicCount ?? 0,
		gatedCount: totals?.gatedCount ?? 0,
		top
	};
}

/** Requests and downloads per UTC day of the window; the first day holds only what the window does. */
export async function activity(db: Db, days: AnalyticsWindow, now = new Date()) {
	const since = windowStart(days, now);
	const perDay = (table: PgTable, at: AnyColumn, where?: SQL) =>
		db
			.select({ bucket: bucketOf(at, 'day'), count: sql<number>`count(*)::int` })
			.from(table)
			.where(and(gte(at, since), where))
			.groupBy(sql`1`);

	const [requests, downloaded] = await Promise.all([
		perDay(accessRequest, accessRequest.createdAt),
		perDay(auditEvent, auditEvent.at, eq(auditEvent.action, 'document.downloaded'))
	]);

	const starts = bucketStarts(since, now, 'day')!;
	return {
		unit: 'day' as const,
		requests: fillBuckets(starts, requests),
		downloads: fillBuckets(starts, downloaded)
	};
}

export async function funnel(
	db: Db,
	days: AnalyticsWindow
): Promise<{
	submitted: number;
	verified: number;
	approved: number;
	denied: number;
	granted: number;
}> {
	const since = windowStart(days);

	const [[requests], [grants]] = await Promise.all([
		db
			.select({
				submitted: sql<number>`count(*)::int`,
				verified: sql<number>`count(*) FILTER (WHERE ${accessRequest.status} <> 'unverified')::int`,
				approved: sql<number>`count(*) FILTER (WHERE ${accessRequest.status} = 'approved')::int`,
				denied: sql<number>`count(*) FILTER (WHERE ${accessRequest.status} = 'denied' AND NOT ${closedByErasure})::int`
			})
			.from(accessRequest)
			// Left: an unverified request has no requester yet.
			.leftJoin(requester, eq(accessRequest.requesterId, requester.id))
			.where(gte(accessRequest.createdAt, since)),

		db
			.select({ granted: sql<number>`count(*)::int` })
			.from(accessGrant)
			.where(gte(accessGrant.grantedAt, since))
	]);

	return {
		submitted: requests?.submitted ?? 0,
		verified: requests?.verified ?? 0,
		approved: requests?.approved ?? 0,
		denied: requests?.denied ?? 0,
		granted: grants?.granted ?? 0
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
