// See https://svelte.dev/docs/kit/types#app.d.ts
// for information about these interfaces
declare global {
	namespace App {
		interface Error {
			message: string;
			id?: string;
			/**
			 * Names a refusal an error page words specially, so the page asks what
			 * happened instead of guessing from the status and the address.
			 */
			code?:
				| 'search-throttled'
				// A manage link whose subscription no longer exists, worded for the
				// subscriber holding an old mail rather than as a mistyped address.
				| 'subscription-link'
				| 'sign-in-failed'
				// A console refusal the error pages word for what the person can do:
				// a role that does not include the page, a consent form issued to
				// someone else, an account disabled while the page was open.
				| 'role'
				| 'consent-not-yours'
				| 'account-disabled';
			/**
			 * With `code: 'role'` from the refusal page: the refused console
			 * section, as an `ADMIN_SECTIONS` path, or a `REFUSED_PAGES` key for a
			 * page in no section, so the page can name it.
			 */
			section?: string;
			/**
			 * With `code: 'sign-in-failed'`: whether another attempt can succeed. A
			 * refusal only an administrator can lift (a disabled account, no group)
			 * is not offered "Sign in again", which would only fail the same way.
			 */
			retry?: boolean;
		}
		interface Locals {
			locale: string;
			/** The locale taken from the URL prefix, or null on an unprefixed path. */
			pathLocale: string | null;
			/** The operator's explicit choice, or null for "follow the OS". */
			theme: import('#lib/theme.ts').Theme | null;
			staff: {
				id: string;
				email: string;
				name: string;
				role: import('$lib/server/auth/roles').StaffRole;
			} | null;
			/**
			 * The verified prospect behind the gated subtree. Never populated on a
			 * public path: the cookie carrying it is scoped to `/{locale}/access`.
			 */
			requester: { id: string; email: string; name: string; company: string } | null;
		}
		interface PageData {
			/**
			 * The breadcrumb's third segment — the record a detail route's `load`
			 * is looking at, in the route's own words. Absent on list screens; the
			 * admin top bar renders it only when a route supplies it, and says the
			 * organisation segment itself either way — the section segment only
			 * for a route with an `ADMIN_SECTIONS` entry, so a route without one
			 * (`/admin/companies/[domain]`, `/admin/_states`) shows organisation
			 * plus this record and nothing between them (spec §7.3). A plain
			 * string because only the route knows what its record is called — an
			 * id in the URL is not a name.
			 *
			 * A page below a record, or a sub-screen with no record of its own
			 * (`grants/new`, `controls/groups`), names itself here too, so the
			 * <h1> carries the page's own name and never "Parent · Page". A page
			 * whose parent is a record rather than the section (an agreement's
			 * version) passes the trail instead: every entry with a `path` (locale-
			 * free) is a link, and the last entry is the page itself.
			 */
			breadcrumb?: string | readonly { label: string; path?: string }[];
		}
		// interface PageState {}
		// interface Platform {}
	}
}

export {};
