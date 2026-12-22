import { error, redirect } from '@sveltejs/kit';
import { parseTheme, safeReturnPath, THEME_COOKIE, THEME_COOKIE_OPTIONS } from '#lib/theme.ts';
import { readForm } from '#lib/server/http/read-form.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request, cookies, locals }) => {
	if (!locals.staff) error(403, 'Not signed in.');

	const form = await readForm(request);
	const theme = parseTheme(form.get('theme'));

	if (!theme) error(400, 'Unknown theme.');

	if (theme === 'system') cookies.delete(THEME_COOKIE, THEME_COOKIE_OPTIONS);
	else cookies.set(THEME_COOKIE, theme, { ...THEME_COOKIE_OPTIONS, maxAge: 60 * 60 * 24 * 365 });

	redirect(303, safeReturnPath(form.get('returnTo')));
};
