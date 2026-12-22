export const ANALYTICS_WINDOWS = [7, 30, 90] as const;
export type AnalyticsWindow = (typeof ANALYTICS_WINDOWS)[number];
export const DEFAULT_WINDOW: AnalyticsWindow = 30;

export function parseWindow(value: string | null): AnalyticsWindow {
	const days = Number(value);
	return (ANALYTICS_WINDOWS as readonly number[]).includes(days)
		? (days as AnalyticsWindow)
		: DEFAULT_WINDOW;
}
