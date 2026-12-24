import type { Trend } from '#lib/components/ui/StatCard.svelte';
import { formatShare } from '#lib/format.ts';
import { m } from '#lib/paraglide/messages.js';

/** Which way is good news; null where neither is. */
type Better = 'up' | 'down' | null;

function trend(
	change: number,
	better: Better,
	text: (size: number, direction: 'up' | 'down') => string
): Trend {
	if (change === 0) return { direction: 'flat', tone: 'neutral', text: m.admin_trend_flat() };
	const direction = change > 0 ? 'up' : 'down';
	const tone = better === null ? 'neutral' : better === direction ? 'good' : 'bad';
	return { direction, tone, text: text(Math.abs(change), direction) };
}

// `0.285 * 100` is just under 28.5, which `formatShare` shows as 29.
const percent = (share: number) => Math.round(Number((share * 100).toPrecision(12)));

export function relativeTrend(
	now: number | null,
	before: number | null,
	better: Better,
	locale: string
): Trend | null {
	if (now === null || before === null) return null;
	if (before === 0) return trend(now, better, () => m.admin_trend_from_none());
	return trend(Math.round(((now - before) / before) * 100), better, (size, direction) => {
		const share = formatShare(size / 100, locale);
		return direction === 'up'
			? m.admin_trend_increase({ share })
			: m.admin_trend_decrease({ share });
	});
}

export function shareTrend(
	now: number | null,
	before: number | null,
	better: Better
): Trend | null {
	if (now === null || before === null) return null;
	return trend(percent(now) - percent(before), better, (count, direction) =>
		direction === 'up'
			? m.admin_trend_points_higher({ count })
			: m.admin_trend_points_lower({ count })
	);
}
