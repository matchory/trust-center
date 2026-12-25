declare global {
	namespace App {
		interface Error {
			message: string;
			id?: string;
			code?:
				| 'search-throttled'
				| 'subscription-link'
				| 'sign-in-failed'
				| 'role'
				| 'consent-not-yours'
				| 'account-disabled';
			/** With `code: 'role'`: an `ADMIN_SECTIONS` path or a `REFUSED_PAGES` key. */
			section?: string;
			retry?: boolean;
		}
		interface Locals {
			locale: string;
			pathLocale: string | null;
			theme: import('#lib/theme.ts').Theme | null;
			staff: {
				id: string;
				email: string;
				name: string;
				role: import('#lib/server/auth/roles.ts').StaffRole;
			} | null;
			requester: { id: string; email: string; name: string; company: string } | null;
		}
		interface PageData {
			/** An array is a trail that ends with the page itself; each `path` is locale-free. */
			breadcrumb?:
				string | readonly { label: string; path?: import('#lib/page-path.ts').AppPath }[];
		}
	}
}

export {};
