import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import {
	accessGrant,
	accessRequest,
	accessRequestDocument,
	auditEvent,
	document,
	requester
} from '../db/schema';
import type { Db } from '../db';

export const ANALYTICS_WINDOWS = [7, 30, 90] as const;
export type AnalyticsWindow = (typeof ANALYTICS_WINDOWS)[number];
export const DEFAULT_WINDOW: AnalyticsWindow = 30;

/**
 * Every dashboard query starts here. `audit_event` is append-only and never
 * pruned, so its size tracks the deployment's age rather than its activity —
 * the only scan affordable forever is one bounded by a range (spec §2).
 */
export function windowStart(days: AnalyticsWindow, now = new Date()): Date {
	return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}

export async function downloads(
	db: Db,
	days: AnalyticsWindow
): Promise<{ publicCount: number; gatedCount: number; top: { slug: string; count: number }[] }> {
	const since = windowStart(days);

	// `meta.tier` rather than a join: the event records the tier it served under,
	// and a document's tier can change afterwards. What happened is what the
	// ledger said at the time.
	const [totals] = await db
		.select({
			publicCount: sql<number>`count(*) FILTER (WHERE ${auditEvent.meta}->>'tier' = 'public')::int`,
			gatedCount: sql<number>`count(*) FILTER (WHERE ${auditEvent.meta}->>'tier' <> 'public')::int`
		})
		.from(auditEvent)
		.where(and(eq(auditEvent.action, 'document.downloaded'), gte(auditEvent.at, since)));

	const top = await db
		.select({
			slug: document.slug,
			count: sql<number>`count(*)::int`
		})
		.from(auditEvent)
		.innerJoin(document, sql`${document.id}::text = ${auditEvent.meta}->>'documentId'`)
		.where(and(eq(auditEvent.action, 'document.downloaded'), gte(auditEvent.at, since)))
		.groupBy(document.slug)
		.orderBy(desc(sql`count(*)`))
		.limit(10);

	return {
		publicCount: totals?.publicCount ?? 0,
		gatedCount: totals?.gatedCount ?? 0,
		top
	};
}

/**
 * Read from `access_request.status` and `access_grant`, not by replaying the
 * log: the rows carry the current state directly, and reconstructing it from
 * events would be a second implementation of state the schema already holds
 * (spec §3.2).
 */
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

	const [requests] = await db
		.select({
			submitted: sql<number>`count(*)::int`,
			// Everything past `unverified` has had its address proven. The first
			// drop-off is the most interesting number on the funnel, so it must not
			// be hidden by counting a submission as a verification.
			verified: sql<number>`count(*) FILTER (WHERE ${accessRequest.status} <> 'unverified')::int`,
			approved: sql<number>`count(*) FILTER (WHERE ${accessRequest.status} = 'approved')::int`,
			denied: sql<number>`count(*) FILTER (WHERE ${accessRequest.status} = 'denied')::int`
		})
		.from(accessRequest)
		.where(gte(accessRequest.createdAt, since));

	const [grants] = await db
		.select({ granted: sql<number>`count(*)::int` })
		.from(accessGrant)
		.where(gte(accessGrant.grantedAt, since));

	return {
		submitted: requests?.submitted ?? 0,
		verified: requests?.verified ?? 0,
		approved: requests?.approved ?? 0,
		denied: requests?.denied ?? 0,
		granted: grants?.granted ?? 0
	};
}

/**
 * What people asked for, which is the honest replacement for view counts: the
 * portal is cached and records no views, so a view metric would be wrong by an
 * unknown factor (spec §1).
 */
export async function demand(
	db: Db,
	days: AnalyticsWindow
): Promise<{ slug: string; requests: number }[]> {
	const since = windowStart(days);

	return db
		.select({ slug: document.slug, requests: sql<number>`count(*)::int` })
		.from(accessRequestDocument)
		.innerJoin(accessRequest, eq(accessRequest.id, accessRequestDocument.requestId))
		.innerJoin(document, eq(document.id, accessRequestDocument.documentId))
		.where(gte(accessRequest.createdAt, since))
		.groupBy(document.slug)
		.orderBy(desc(sql`count(*)`))
		.limit(10);
}

export type CompanyDetail = {
	domain: string;
	requesters: { id: string; name: string; email: string; firstSeenAt: Date }[];
	grants: { id: string; grantedAt: Date; expiresAt: Date | null; revokedAt: Date | null }[];
	downloads: {
		slug: string;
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

	// Attribution runs through `requester`, so an erased requester — whose
	// company_domain is emptied — falls out of every company by construction
	// rather than by a filter somebody has to remember (spec §4.1).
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

/**
 * The one all-time read, bounded by subject instead of by time: its cost
 * tracks one company's own activity rather than the ledger's age (spec §2).
 */
export async function companyDetail(db: Db, domain: string): Promise<CompanyDetail> {
	const requesters = await db
		.select({
			id: requester.id,
			name: requester.name,
			email: requester.email,
			firstSeenAt: requester.firstSeenAt
		})
		.from(requester)
		.where(and(eq(requester.companyDomain, domain), sql`${domain} <> ''`))
		.orderBy(requester.firstSeenAt);

	const ids = requesters.map((row) => row.id);
	if (ids.length === 0) return { domain, requesters: [], grants: [], downloads: [] };

	const grants = await db
		.select({
			id: accessGrant.id,
			grantedAt: accessGrant.grantedAt,
			expiresAt: accessGrant.expiresAt,
			revokedAt: accessGrant.revokedAt
		})
		.from(accessGrant)
		.where(inArray(accessGrant.requesterId, ids))
		.orderBy(desc(accessGrant.grantedAt));

	const rows = await db
		.select({
			slug: document.slug,
			at: auditEvent.at,
			version: sql<number | null>`(${auditEvent.meta}->>'version')::int`,
			// Text, not a foreign key — `auditEvent.actorId` names no `references()`,
			// because `purgeRequester` must be free to null it without a constraint
			// getting in the way. Safe as a plain string here for the same reason
			// the `inArray` below is: this column already carries the id as text.
			requesterId: sql<string>`${auditEvent.actorId}`
		})
		.from(auditEvent)
		.innerJoin(document, sql`${document.id}::text = ${auditEvent.meta}->>'documentId'`)
		// `actor_id` is text and the ids are uuid strings, so this is a plain
		// inArray. What actually removes an erased requester from this query is
		// the domain filter above: their company_domain is blanked to '', so they
		// never make it into `ids` in the first place. The nulled actor_id below
		// is a second, independent guarantee — it matters only if `ids`
		// construction is ever loosened to admit them again.
		.where(and(eq(auditEvent.action, 'document.downloaded'), inArray(auditEvent.actorId, ids)))
		.orderBy(desc(auditEvent.at));

	// The report's whole purpose (spec §4) is naming who took what, so the
	// join back to a name happens here rather than leaving two lists for a
	// caller to reconcile. Every `requesterId` above is drawn from `ids`, which
	// is exactly the set `requesters` was built from, so the lookup cannot miss.
	const nameById = new Map(requesters.map((r) => [r.id, r.name]));
	const downloads = rows.map((row) => ({ ...row, requesterName: nameById.get(row.requesterId)! }));

	return { domain, requesters, grants, downloads };
}
