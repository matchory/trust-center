/** `color` is what LayerChart fills with, `swatch` the same colour as a class for a legend. */
export const TONES = {
	accent: { color: 'var(--ui-accent)', swatch: 'bg-accent' },
	tint: {
		color: 'color-mix(in oklab, var(--ui-accent) 40%, transparent)',
		swatch: 'bg-accent/40'
	},
	muted: { color: 'var(--ui-ink-faint)', swatch: 'bg-ink-faint' },
	quiet: { color: 'var(--ui-line-strong)', swatch: 'bg-line-strong' }
} as const;

export type Tone = keyof typeof TONES;
export type Series = { key: string; label: string; tone: Tone };
export type SeriesRow = { start: string } & Record<string, number | string>;

export const seriesTotal = (rows: readonly SeriesRow[], key: string) =>
	rows.reduce((sum, row) => sum + Math.abs(Number(row[key])), 0);

export const PLOT_PADDING = { top: 8, right: 4, left: 28 };
const THICKEST = 24;

/** The band padding that keeps a column at most 24px thick in a plot this wide. */
export function bandPadding(
	width: number,
	bands: number,
	padding: { left: number; right: number } = PLOT_PADDING
): number {
	const band = (width - padding.left - padding.right) / Math.max(1, bands);
	return band > 0 ? Math.max(0.2, 1 - THICKEST / band) : 0.2;
}
