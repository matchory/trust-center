import { error, redirect } from '@sveltejs/kit';
import { parseTheme, safeReturnPath, THEME_COOKIE, THEME_COOKIE_OPTIONS } from '#lib/theme.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import type { RequestHandler } from './$types';

/**
 * A form POST rather than a fetch, because nothing else in the admin area
 * needs client JavaScript to render correctly and a preference toggled twice a
 * year does not justify being the exception. The cost is one navigation; what
 * it buys is no hydration dependency, no localStorage, and no flash of the
 * wrong theme on the next load.
 *
 * `+server.ts` does not run the `(admin)` layout's server load, so the staff
 * check that guards every admin *page* does not apply here and is made
 * explicitly.
 */
export const POST: RequestHandler = async ({ request, cookies, locals }) => {
	if (!locals.staff) error(403, 'Not signed in.');

	const form = await readForm(request);
	const theme = parseTheme(form.get('theme'));

	if (!theme) error(400, 'Unknown theme.');

	// "System" is the absence of a preference, so it is stored as the absence of
	// a cookie. Every attribute must match how it was set or the delete silently
	// does nothing — see THEME_COOKIE_OPTIONS.
	if (theme === 'system') cookies.delete(THEME_COOKIE, THEME_COOKIE_OPTIONS);
	else cookies.set(THEME_COOKIE, theme, { ...THEME_COOKIE_OPTIONS, maxAge: 60 * 60 * 24 * 365 });

	redirect(303, safeReturnPath(form.get('returnTo')));
};
