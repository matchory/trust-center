import type { RoutePrefix } from '#lib/route-prefix.ts';

export const THEMES = ['light', 'dark', 'system'] as const;

export type Theme = (typeof THEMES)[number];

export const THEME_COOKIE = '__Host-tc_theme';

/** Set and delete must match attribute for attribute, or the browser ignores the deletion. */
export const THEME_COOKIE_OPTIONS = {
	path: '/',
	httpOnly: true,
	sameSite: 'lax',
	secure: true
} as const;

export function parseTheme(value: unknown): Theme | null {
	return typeof value === 'string' && (THEMES as readonly string[]).includes(value)
		? (value as Theme)
		: null;
}

export function themeAttribute(value: unknown): string {
	const theme = parseTheme(value);
	return theme === 'light' || theme === 'dark' ? ` data-theme="${theme}"` : '';
}

/** Admin only: portal HTML is cached publicly and must not vary by a cookie. */
export function isAdminRoute(routeId: string | null): boolean {
	return routeId?.startsWith('/(admin)' satisfies RoutePrefix) ?? false;
}

// The URL parser strips tab, CR and LF, so `/\t/evil.example` is read as `//evil.example`; `/\`
// starts an authority too.
export function safeReturnPath(value: unknown): string {
	if (typeof value !== 'string') return '/admin';

	const asParsed = value.replace(/[\t\r\n]/g, '');
	return /^\/(?![/\\])/.test(asParsed) ? asParsed : '/admin';
}
