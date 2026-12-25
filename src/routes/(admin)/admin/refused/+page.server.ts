import { error, redirect } from '@sveltejs/kit';
import { refusedPage } from '#lib/admin/refusal.ts';
import { ADMIN_SECTIONS, isSectionActive } from '#lib/admin/sections.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { roleReaches } from '#lib/server/auth/console-routes.ts';
import type { PageServerLoad } from './$types';

// The hook (`refuseRole`) sends a refused navigation here. `from` is caller input: only looked up,
// never echoed, and checked against the role again.
export const load: PageServerLoad = ({ url, locals }) => {
	const key = url.searchParams.get('from');
	const section = key
		? ADMIN_SECTIONS.filter(
				(entry) => entry.path !== '/admin' && isSectionActive(entry.path, `/admin/${key}`)
			).sort((a, b) => b.path.length - a.path.length)[0]
		: undefined;
	const role = locals.staff?.role;
	const outside = refusedPage(key);
	if (key && outside && role && !roleReaches(role, outside.routeId)) {
		error(403, {
			message: 'Your role does not include this page.',
			code: 'role',
			section: key
		});
	}
	if (!section || !role || roleReaches(role, `/(admin)${section.path}`)) {
		redirect(303, localizePath('/admin', locals.locale));
	}
	error(403, {
		message: 'Your role does not include this section.',
		code: 'role',
		section: section.path
	});
};
