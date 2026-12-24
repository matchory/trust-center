import { formatShare } from '#lib/format.ts';
import { m } from '#lib/paraglide/messages.js';

export type Trend = {
	direction: 'up' | 'down' | 'flat';
	tone: 'good' | 'bad' | 'neutral';
	text: string;
};

/** Which way is good news; null where neither is. */
type Better = 'up' | 'down' | null;

function trend(change: number, better: Better, text: (size: number) => string): Trend {
	if (change === 0) return { direction: 'flat', tone: 'neutral', text: m.admin_trend_flat() };
	const direction = change > 0 ? 'up' : 'down';
	const tone = better === null ? 'neutral' : better === direction ? 'good' : 'bad';
	return { direction, tone, text: text(Math.abs(change)) };
}

/** The change relative to the value before, in whole percent. */
export function relativeTrend(
	now: number | null,
	before: number | null,
	better: Better,
	locale: string
): Trend | null {
	if (now === null || before === null) return null;
	if (before === 0) {
		return trend(now, better, () => m.admin_trend_from_none());
	}
	const change = Math.round(((now - before) / before) * 100);
	return trend(change, better, (size) => {
		const share = formatShare(size / 100, locale);
		return change > 0 ? m.admin_trend_increase({ share }) : m.admin_trend_decrease({ share });
	});
}

/** The change between two shares, in points: a percentage of a percentage misleads. */
export function shareTrend(
	now: number | null,
	before: number | null,
	better: Better
): Trend | null {
	if (now === null || before === null) return null;
	const change = Math.round(now * 100) - Math.round(before * 100);
	return trend(change, better, (count) =>
		change > 0 ? m.admin_trend_points_higher({ count }) : m.admin_trend_points_lower({ count })
	);
}
