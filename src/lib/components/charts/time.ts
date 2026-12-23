import { utcDay } from '#lib/format.ts';
import { lastInstant, type BucketUnit } from '#lib/time-buckets.ts';

const FORMATS: Record<
	BucketUnit,
	{ axis: Intl.DateTimeFormatOptions; full: Intl.DateTimeFormatOptions }
> = {
	hour: {
		axis: { hour: '2-digit', minute: '2-digit' },
		full: { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }
	},
	day: {
		axis: { day: 'numeric', month: 'short' },
		full: { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }
	},
	week: {
		axis: { day: 'numeric', month: 'short' },
		full: { day: 'numeric', month: 'short', year: 'numeric' }
	},
	month: { axis: { month: 'short', year: '2-digit' }, full: { month: 'long', year: 'numeric' } },
	year: { axis: { year: 'numeric' }, full: { year: 'numeric' } }
};

/** Buckets are cut in UTC, so they are named in UTC. */
export function bucketLabel(
	start: string,
	unit: BucketUnit,
	locale: string,
	form: 'axis' | 'full'
): string {
	const date = new Date(start);
	const format = (value: Date) =>
		new Intl.DateTimeFormat(locale, { ...FORMATS[unit][form], timeZone: 'UTC' }).format(value);
	if (unit === 'week' && form === 'full') {
		return `${format(date)} – ${format(lastInstant(date, unit))}`;
	}
	return format(date);
}

/** The first and last UTC day of a bucket, as `YYYY-MM-DD`. */
export function bucketDays(start: string, unit: BucketUnit): { from: string; to: string } {
	const date = new Date(start);
	return { from: utcDay(date), to: utcDay(lastInstant(date, unit)) };
}
