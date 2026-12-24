import { and, sql } from 'drizzle-orm';
import { spanOf } from '../analytics';
import type { Db } from '../db';
import { bucketOf, fillBuckets } from '../db/buckets';
import { auditEvent } from '../db/schema';
import { DEFAULT_TIMEZONE } from '../../insights';
import { bucketStart, bucketStarts, wallClock, type BucketUnit } from '../../time-buckets';
import { matchConditions, type AuditMatch } from './index';

const DEFAULT_DAYS = 30;
const MAX_BUCKETS = 400;
const DAY = 86_400_000;

function unitFor(days: number): BucketUnit {
	if (days <= 2) return 'hour';
	if (days <= 92) return 'day';
	if (days <= 731) return 'week';
	if (days <= 3660) return 'month';
	return 'year';
}

/** Null when the range is empty, or would need more buckets than a chart can show. */
export function planFrequency(
	range: Pick<AuditMatch, 'from' | 'to'>,
	now = new Date()
): { unit: BucketUnit; from: Date; to: Date; starts: Date[] } | null {
	const to = range.to ?? now;
	const from = range.from ?? new Date(bucketStart(to, 'day').getTime() - (DEFAULT_DAYS - 1) * DAY);
	if (from > to) return null;

	const unit = unitFor((to.getTime() - from.getTime()) / DAY);
	const starts = bucketStarts(from, to, unit, MAX_BUCKETS);
	return starts && { unit, from, to, starts };
}

/** `from`, `to` and the buckets are the timezone's clock, written as if it were UTC. */
export async function eventFrequency(
	db: Db,
	match: AuditMatch,
	now = new Date(),
	timezone = DEFAULT_TIMEZONE
) {
	const plan = planFrequency(
		{
			from: match.from && wallClock(match.from, timezone),
			to: match.to && wallClock(match.to, timezone)
		},
		wallClock(now, timezone)
	);
	if (!plan) return null;

	const day = plan.from.toISOString().slice(0, 10);
	const from = match.from ?? (await spanOf(db, { from: day, to: day }, timezone)).since;

	const rows = await db
		.select({
			bucket: bucketOf(auditEvent.at, plan.unit, timezone),
			count: sql<number>`count(*)::int`
		})
		.from(auditEvent)
		// Not `plan.to`: `now` is cut to the millisecond, and `at` holds microseconds.
		.where(and(...matchConditions({ ...match, from })))
		.groupBy(sql`1`);

	return { unit: plan.unit, from: plan.from, to: plan.to, buckets: fillBuckets(plan.starts, rows) };
}
