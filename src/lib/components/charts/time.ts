import { formatCount, utcDay } from '#lib/format.ts';
import { m } from '#lib/paraglide/messages.js';
import { lastInstant, type BucketUnit } from '#lib/time-buckets.ts';
import type { Figures } from './FigureTable.svelte';
import type { Series, SeriesRow } from './series';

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

/** The first and last UTC day of a bucket that `range` holds, as `YYYY-MM-DD`. */
export function bucketDays(
	start: string,
	unit: BucketUnit,
	range: { from: Date; to: Date }
): { from: string; to: string } {
	const first = new Date(start);
	const last = lastInstant(first, unit);
	return {
		from: utcDay(first < range.from ? range.from : first),
		to: utcDay(last > range.to ? range.to : last)
	};
}

export const TICK_SPACING = 80;

/** The axes and tooltip every chart over time buckets has; `named` turns a chart's x value into its label. */
export function timeChartProps<X>(locale: string, named: (x: X, form: 'axis' | 'full') => string) {
	const count = (value: number) => formatCount(Math.abs(value), locale);
	return {
		xAxis: { format: (x: X) => named(x, 'axis'), tickSpacing: TICK_SPACING },
		// A small scale is ticked at halves, which no count is.
		yAxis: { ticks: 3, format: (value: number) => (Number.isInteger(value) ? count(value) : '') },
		tooltip: {
			hideTotal: true,
			header: { format: (x: X) => named(x, 'full') },
			item: { format: count }
		}
	};
}

/** A time chart's rows as a table, and each row as the sentence its tooltip shows. */
export function seriesFigures(
	rows: readonly SeriesRow[],
	series: readonly Series[],
	unit: BucketUnit,
	locale: string
): Figures {
	return {
		head: [m.admin_insights_table_period(), ...series.map((entry) => entry.label)],
		rows: rows.map((row) => [
			bucketLabel(row.start, unit, locale, 'full'),
			...series.map((entry) => formatCount(Math.abs(Number(row[entry.key])), locale))
		])
	};
}

export function seriesSentence(
	row: SeriesRow,
	series: readonly Series[],
	unit: BucketUnit,
	locale: string
): string {
	const counts = series.map(
		(entry) => `${entry.label} ${formatCount(Math.abs(Number(row[entry.key])), locale)}`
	);
	return `${bucketLabel(row.start, unit, locale, 'full')}: ${counts.join(', ')}`;
}
