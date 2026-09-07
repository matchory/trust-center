import { and, desc, eq, gte, sql } from 'drizzle-orm';
import { auditEvent, document } from '../db/schema';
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
