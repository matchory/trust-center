/**
 * The dashboard's time windows, here rather than in `server/analytics` because
 * the buttons that offer them and the load that validates them must be the same
 * list. They were two lists — a server tuple and a literal array in the
 * component — and a mismatch is invisible: `parseWindow` silently falls back to
 * the default, so a button for a window the server does not accept just looks
 * broken. Same reason `access-types.ts` exists: a component may not import a
 * server module.
 *
 * There is deliberately no all-time option (spec §2).
 */
export const ANALYTICS_WINDOWS = [7, 30, 90] as const;
export type AnalyticsWindow = (typeof ANALYTICS_WINDOWS)[number];
export const DEFAULT_WINDOW: AnalyticsWindow = 30;

/**
 * A hand-edited window is dropped rather than 400'd — the same choice the audit
 * page makes for its date filters.
 */
export function parseWindow(value: string | null): AnalyticsWindow {
	const days = Number(value);
	return (ANALYTICS_WINDOWS as readonly number[]).includes(days)
		? (days as AnalyticsWindow)
		: DEFAULT_WINDOW;
}
