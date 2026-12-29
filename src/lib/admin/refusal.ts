import type { RouteId } from '$app/types';
import { m } from '#lib/paraglide/messages.js';

/** Keyed by the route id under `/admin` without its parameters, as `refuseRole` names them. */
export const REFUSED_PAGES: Readonly<Record<string, { routeId: RouteId; body: () => string }>> = {
	companies: {
		routeId: '/(admin)/admin/companies/[domain]',
		body: () => m.admin_error_role_company_body()
	},
	'companies/report': {
		routeId: '/(admin)/admin/companies/[domain]/report',
		body: () => m.admin_error_role_company_report_body()
	},
	'requests/export': {
		routeId: '/(admin)/admin/requests/export',
		body: () => m.admin_error_role_requests_export_body()
	}
};

export function refusedPage(key: string | null | undefined) {
	return key && Object.hasOwn(REFUSED_PAGES, key) ? REFUSED_PAGES[key] : undefined;
}

/** Takes the section's name: the root error page ships to every visitor, and the list is large. */
export function consoleRefusal(
	error: Pick<App.Error, 'code' | 'section'> | null | undefined,
	sectionLabel?: string
): { title: string; body: string } {
	switch (error?.code) {
		case 'role': {
			const outside = refusedPage(error.section);
			if (outside) return { title: m.admin_error_forbidden_title(), body: outside.body() };
			return {
				title: m.admin_error_forbidden_title(),
				body: sectionLabel
					? m.admin_error_role_section_body({ section: sectionLabel })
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
