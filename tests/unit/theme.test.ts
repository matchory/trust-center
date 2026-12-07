import { describe, expect, it } from 'vitest';
import {
	isAdminRoute,
	parseTheme,
	safeReturnPath,
	THEME_COOKIE,
	THEME_COOKIE_OPTIONS,
	themeAttribute
} from '#lib/theme.ts';

describe('parseTheme', () => {
	it.each(['light', 'dark', 'system'])('accepts %s', (value) => {
		expect(parseTheme(value)).toBe(value);
	});

	it.each([undefined, null, 42, 'Dark', 'sepia', ''])('rejects %o', (value) => {
		expect(parseTheme(value)).toBeNull();
	});
});

describe('themeAttribute', () => {
	it.each([
		['dark', ' data-theme="dark"'],
		['light', ' data-theme="light"']
	])('writes an attribute for the explicit choice %s', (value, expected) => {
		expect(themeAttribute(value)).toBe(expected);
	});

	// "System" writes nothing, so the CSS falls through to
	// prefers-color-scheme. An absent cookie and a stored "system" therefore
	// mean the same thing, and only one of them needs storing.
	it.each(['system', null, undefined, 'nonsense'])('writes nothing for %o', (value) => {
		expect(themeAttribute(value)).toBe('');
	});
});

describe('isAdminRoute', () => {
	// Route ids carry the group, verified against .svelte-kit/types — which is
	// what makes this independent of the locale prefix in the URL.
	it.each(['/(admin)/admin', '/(admin)/admin/grants', '/(admin)/admin/settings/branding'])(
		'recognises %s',
		(routeId) => {
			expect(isAdminRoute(routeId)).toBe(true);
		}
	);

	// A portal response must never carry the attribute: portal pages are
	// cacheable and cookie-free, and HTML varying by cookie lets a shared cache
	// serve one visitor's theme to another (spec §5.1).
	it.each(['/(portal)/documents', '/api/documents/[fileId=uuid]', '/branding.css', null])(
		'refuses %o',
		(routeId) => {
			expect(isAdminRoute(routeId)).toBe(false);
		}
	);
});

describe('safeReturnPath', () => {
	it.each(['/admin', '/de/admin/grants', '/admin/settings/integrations?tab=sink'])(
		'passes the same-origin path %s through',
		(value) => {
			expect(safeReturnPath(value)).toBe(value);
		}
	);

	// A second slash or a backslash turns the value into an authority, and the
	// 303 leaves the origin. There is no redirectTo precedent in this codebase
	// to copy, which is why this is spelled out and tested.
	it.each(['//evil.example', '/\\evil.example', 'https://evil.example', 'admin', '', 7, null])(
		'falls back to /admin for %o',
		(value) => {
			expect(safeReturnPath(value)).toBe('/admin');
		}
	);

	// The URL parser strips these three before parsing, so each of these reaches
	// the browser as `//evil.example`. Validating the raw string passes a URL
	// nobody ever resolves.
	it.each(['/\t/evil.example', '/\r/evil.example', '/\n/evil.example', '/\t\t/evil.example'])(
		'falls back to /admin for %j, which the parser would re-form as //evil.example',
		(value) => {
			expect(safeReturnPath(value)).toBe('/admin');
		}
	);

	// The proof, rather than a restatement of the regex: whatever comes back must
	// resolve against the app's origin and stay there.
	it.each([
		'/admin',
		'//evil.example',
		'/\\evil.example',
		'/\t/evil.example',
		'/\r\n//evil.example',
		'https://evil.example'
	])('never returns a value that resolves off-origin, for %j', (value) => {
		expect(new URL(safeReturnPath(value), 'https://trust.example.test').origin).toBe(
			'https://trust.example.test'
		);
	});
});

describe('the cookie', () => {
	// The __Host- prefix mandates Secure, Path=/ and no Domain; a browser
	// silently rejects any Set-Cookie that breaks one, deletions included. Same
	// reasoning, and the same shape, as STAFF_COOKIE_OPTIONS.
	it('is __Host- prefixed and carries options the prefix permits', () => {
		expect(THEME_COOKIE).toBe('__Host-tc_theme');
		expect(THEME_COOKIE_OPTIONS).toEqual({
			path: '/',
			httpOnly: true,
			sameSite: 'lax',
			secure: true
		});
	});
});
