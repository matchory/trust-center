import { sql, type AnyColumn } from 'drizzle-orm';
import type { BucketCount, BucketUnit } from '../../time-buckets';

/** The bucket a timestamp falls in, as the ISO text `Date.toISOString` gives its start. */
export function bucketOf(column: AnyColumn, unit: BucketUnit) {
	return sql<string>`to_char(date_trunc(${sql.raw(`'${unit}'`)}, ${column}, 'UTC') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
}

export function fillBuckets(
	starts: Date[],
	rows: { bucket: string; count: number }[]
): BucketCount[] {
	const counts = new Map(rows.map((row) => [row.bucket, row.count]));
	return starts.map((start) => {
		const iso = start.toISOString();
		return { start: iso, count: counts.get(iso) ?? 0 };
	});
}
