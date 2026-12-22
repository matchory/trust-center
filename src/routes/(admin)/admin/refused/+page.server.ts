import { error, redirect } from '@sveltejs/kit';
import { refusedPage } from '#lib/admin/refusal.ts';
import { ADMIN_SECTIONS, isSectionActive } from '#lib/admin/sections.ts';
import { localizePath } from '#lib/i18n/locale.ts';
import { approverMayReach } from '#lib/server/auth/admin-routes.ts';
import { contributorMayReach } from '#lib/server/auth/contributor-routes.ts';
import type { StaffRole } from '#lib/server/auth/roles.ts';
import type { PageServerLoad } from './$types';

/** The hook's own gate, asked about the refused route. */
function reaches(role: StaffRole, routeId: string): boolean {
	if (role === 'contributor') return contributorMayReach(routeId);
	if (role === 'approver') return approverMayReach(routeId);
	return true;
}

// Where `handle` sends a browser's page navigation to a console route the
// person's role does not include (`refuseRole`), with the refused route's path
// as `from`, which is only ever looked up in `REFUSED_PAGES` and
// `ADMIN_SECTIONS`. On every role's
// allow-list, so it renders in the console's shell with the navigation that
// role is shown. The sentence it ends in must be true for whoever opens it:
// with no key, an unknown one, or one the person's role does reach (an admin, a
// bookmark, a role since raised), there is nothing to refuse, and the person is
// sent on to the console.
export const load: PageServerLoad = ({ url, locals }) => {
	const key = url.searchParams.get('from');
	// The section that owns the refused page, the longest match winning, so a
	// record under `/admin/settings/access` is that section's and not a
	// broader one's.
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
	if (!section || section.path === '/admin' || !role || reaches(role, `/(admin)${section.path}`)) {
		redirect(303, localizePath('/admin', locals.locale));
	}
	error(403, {
		message: 'Your role does not include this section.',
		code: 'role',
		section: section.path
	});
};
