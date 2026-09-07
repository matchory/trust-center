import { and, desc, eq, gte, sql } from 'drizzle-orm';
import {
	accessGrant,
	accessRequest,
	accessRequestDocument,
	auditEvent,
	document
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
