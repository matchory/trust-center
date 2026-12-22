import { error, redirect } from '@sveltejs/kit';
import { refusedPage } from '#lib/admin/refusal.ts';
import { ADMIN_SECTIONS, isSectionActive } from '#lib/admin/sections.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { approverMayReach } from '#lib/server/auth/admin-routes.ts';
import { contributorMayReach } from '#lib/server/auth/contributor-routes.ts';
import type { StaffRole } from '#lib/server/auth/roles.ts';
import type { PageServerLoad } from './$types';

function reaches(role: StaffRole, routeId: string): boolean {
	if (role === 'contributor') return contributorMayReach(routeId);
	if (role === 'approver') return approverMayReach(routeId);
	return true;
}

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
	if (key && outside && role && !reaches(role, outside.routeId)) {
		error(403, {
			message: 'Your role does not include this page.',
			code: 'role',
			section: key
		});
	}
	if (!section || !role || reaches(role, `/(admin)${section.path}`)) {
		redirect(303, localizePath('/admin', locals.locale));
	}
	error(403, {
		message: 'Your role does not include this section.',
		code: 'role',
		section: section.path
	});
};
