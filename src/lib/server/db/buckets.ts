import { sql, type AnyColumn, type SQL } from 'drizzle-orm';
import type { BucketCount, BucketUnit } from '../../time-buckets';

/** The bucket a timestamp falls in, as the ISO text `Date.toISOString` gives its start. */
export function bucketOf(column: AnyColumn | SQL, unit: BucketUnit) {
	return sql<string>`to_char(date_trunc(${sql.raw(`'${unit}'`)}, ${column}, 'UTC') AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
}

/** One row per start, in order; a bucket no row names gets `zero`. */
export function fillSeries<T extends object>(
	starts: Date[],
	rows: (T & { bucket: string })[],
	zero: T
): ({ start: string } & T)[] {
	const byBucket = new Map(rows.map(({ bucket, ...rest }) => [bucket, rest as unknown as T]));
	return starts.map((start) => {
		const iso = start.toISOString();
		return { start: iso, ...(byBucket.get(iso) ?? zero) };
	});
}

export function fillBuckets(
	starts: Date[],
	rows: { bucket: string; count: number }[]
): BucketCount[] {
	return fillSeries(starts, rows, { count: 0 });
}
