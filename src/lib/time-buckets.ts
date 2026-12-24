export type BucketUnit = 'hour' | 'day' | 'week' | 'month' | 'year';
export type BucketCount = { start: string; count: number };

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// `Date.UTC` reads a year below 100 as 19xx.
function utc(year: number, month: number, day: number, hour = 0): Date {
	const date = new Date(0);
	date.setUTCFullYear(year, month, day);
	date.setUTCHours(hour);
	return date;
}

/** What a clock in the timezone shows at an instant, as the date whose UTC fields say the same. */
export function wallClock(date: Date, timezone: string): Date {
	const parts = new Intl.DateTimeFormat('en', {
		timeZone: timezone,
		hourCycle: 'h23',
		year: 'numeric',
		month: 'numeric',
		day: 'numeric',
		hour: 'numeric',
		minute: 'numeric',
		second: 'numeric'
	}).formatToParts(date);
	const part = (type: string) => Number(parts.find((entry) => entry.type === type)!.value);
	const wall = utc(part('year'), part('month') - 1, part('day'), part('hour'));
	wall.setUTCMinutes(part('minute'), part('second'), date.getUTCMilliseconds());
	return wall;
}

/** Weeks start on Monday, as Postgres' `date_trunc('week')` has them. */
export function bucketStart(date: Date, unit: BucketUnit): Date {
	const year = date.getUTCFullYear();
	const month = date.getUTCMonth();
	const day = date.getUTCDate();
	if (unit === 'year') return utc(year, 0, 1);
	if (unit === 'month') return utc(year, month, 1);
	if (unit === 'week') return utc(year, month, day - ((date.getUTCDay() + 6) % 7));
	if (unit === 'day') return utc(year, month, day);
	return utc(year, month, day, date.getUTCHours());
}

export function nextBucket(start: Date, unit: BucketUnit): Date {
	if (unit === 'year') return utc(start.getUTCFullYear() + 1, 0, 1);
	if (unit === 'month') return utc(start.getUTCFullYear(), start.getUTCMonth() + 1, 1);
	return new Date(start.getTime() + (unit === 'week' ? 7 * DAY : unit === 'day' ? DAY : HOUR));
}

/** Null when the range holds more than `max` buckets. */
export function bucketStarts(
	from: Date,
	to: Date,
	unit: BucketUnit,
	max = Infinity
): Date[] | null {
	const starts: Date[] = [];
	for (let start = bucketStart(from, unit); start <= to; start = nextBucket(start, unit)) {
		if (starts.length === max) return null;
		starts.push(start);
	}
	return starts;
}

export function lastInstant(start: Date, unit: BucketUnit): Date {
	return new Date(nextBucket(start, unit).getTime() - 1);
}
