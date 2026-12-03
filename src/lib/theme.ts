export const THEMES = ['light', 'dark', 'system'] as const;

export type Theme = (typeof THEMES)[number];

export const THEME_COOKIE = '__Host-tc_theme';

/**
 * The same shape, and the same reasoning, as STAFF_COOKIE_OPTIONS: the
 * `__Host-` prefix mandates `Secure`, `Path=/` and no `Domain`, and a browser
 * silently rejects any `Set-Cookie` for such a name that breaks one of them —
 * deletions included. Set and delete therefore share this object rather than
 * spelling the attributes out at each call site and drifting.
 */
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

/**
 * What `hooks.server.ts` substitutes for `%theme%` in `app.html`.
 *
 * "System" deliberately produces nothing: the CSS then falls through to
 * `prefers-color-scheme`, so an absent cookie and a stored "system" are the
 * same state and only one of them has to be represented.
 */
export function themeAttribute(value: unknown): string {
	const theme = parseTheme(value);
	return theme === 'light' || theme === 'dark' ? ` data-theme="${theme}"` : '';
}

/**
 * Route ids carry their group, so `/(admin)/admin/grants` is the id whatever
 * locale prefix the URL had.
 *
 * The attribute is written for admin responses only. Portal responses are
 * cacheable and cookie-free by design; HTML that varied by a cookie would let a
 * shared cache serve one visitor's theme to another, and the `Vary: Cookie`
 * that fixed it would defeat the caching the portal exists to allow (spec §5.1).
 */
export function isAdminRoute(routeId: string | null): boolean {
	return routeId?.startsWith('/(admin)') ?? false;
}

/**
 * A same-origin path, or `/admin`.
 *
 * `//host` and `/\host` are both authorities to a browser, so a 303 to either
 * leaves the origin. One leading slash, and the next character may not be
 * another slash or a backslash.
 *
 * The strip is not cosmetic. The WHATWG URL parser removes ASCII tab, CR and LF
 * from a URL before parsing it, so `/\t/evil.example` is resolved as
 * `//evil.example` — protocol-relative, and off the origin. A tab is a legal
 * header character, so such a value survives intact into `Location`. Validating
 * the raw string would therefore pass a URL the browser never sees; what is
 * checked here is what the parser will actually read.
 */
export function safeReturnPath(value: unknown): string {
	if (typeof value !== 'string') return '/admin';

	const asParsed = value.replace(/[\t\r\n]/g, '');
	return /^\/(?![/\\])/.test(asParsed) ? asParsed : '/admin';
}
