import { ADMIN_SECTIONS } from '#lib/admin/sections.ts';
import { m } from '#lib/paraglide/messages.js';

/**
 * The console's pages that belong to no section, so that a refusal can still
 * say what was refused. Keyed as `refuseRole` names them: the route id under
 * `/admin`, without its parameters. The route id beside each is what the role
 * gates are asked about.
 */
export const REFUSED_PAGES: Readonly<Record<string, { routeId: string; body: () => string }>> = {
	companies: {
		routeId: '/(admin)/admin/companies/[domain]',
		body: () => m.admin_error_role_company_body()
	},
	'companies/report': {
		routeId: '/(admin)/admin/companies/[domain]/report',
		body: () => m.admin_error_role_company_report_body()
	}
};

/** The entry a key from the address names; only the table's own keys match. */
export function refusedPage(key: string | null | undefined) {
	return key && Object.hasOwn(REFUSED_PAGES, key) ? REFUSED_PAGES[key] : undefined;
}

/**
 * How the console words a 403, by the code the refusal carries. A refusal with
 * a code says what the person can do about it (a role, a form issued to
 * someone else, a disabled account must not read as a page permission); one
 * without says only that the account is not allowed, since an operation's
 * refusal does not say which of its rules refused.
 */
export function consoleRefusal(error: Pick<App.Error, 'code' | 'section'> | null | undefined): {
	title: string;
	body: string;
} {
	switch (error?.code) {
		case 'role': {
			// The refusal page names the section, or the page that is in none; a
			// refusal of the page's own data or form says only that the role does
			// not include it.
			const outside = refusedPage(error.section);
			if (outside) return { title: m.admin_error_forbidden_title(), body: outside.body() };
			const section = ADMIN_SECTIONS.find((entry) => entry.path === error.section);
			return {
				title: m.admin_error_forbidden_title(),
				body: section
					? m.admin_error_role_section_body({ section: section.label() })
					: m.admin_error_role_body()
			};
		}
		case 'consent-not-yours':
			return {
				title: m.admin_error_forbidden_title(),
				body: m.admin_error_consent_not_yours_body()
			};
		case 'account-disabled':
			return {
				title: m.admin_error_account_disabled_title(),
				body: m.admin_error_account_disabled_body()
			};
		default:
			return { title: m.admin_error_forbidden_title(), body: m.admin_error_forbidden_body() };
	}
}
