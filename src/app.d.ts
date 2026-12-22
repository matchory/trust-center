declare global {
	namespace App {
		interface Error {
			message: string;
			id?: string;
			code?: 'search-throttled' | 'sign-in-failed';
		}
		interface Locals {
			locale: string;
			pathLocale: string | null;
			theme: import('#lib/theme.ts').Theme | null;
			staff: {
				id: string;
				email: string;
				name: string;
				role: import('$lib/server/auth/roles').StaffRole;
			} | null;
			requester: { id: string; email: string; name: string; company: string } | null;
		}
		interface PageData {
			breadcrumb?: string;
		}
	}
}

export {};
