import { error, redirect, type RequestEvent } from '@sveltejs/kit';
import { localizePath } from '../../i18n/locale';

/**
 * The admin-only gate, in one place. Three surfaces need it — the audit log,
 * integrations and API clients — and each has its own reason and its own
 * message, but the role test and the narrowing that follows it are the same
 * every time. Three copies of a role test is how one of them comes to be
 * forgotten, and a fourth admin-only surface must not have to rediscover that
 * `locals.staff` is only non-null after the check.
 *
 * The message stays the caller's: refusing with the reason this particular
 * surface is restricted is what makes a 403 answerable.
 */
export function requireAdminRole(locals: App.Locals, message: string): { id: string } {
	if (locals.staff?.role !== 'admin') {
		error(403, message);
	}
	return { id: locals.staff.id };
}

/**
 * A console download that another site navigated to is sent to the page it
 * belongs to instead. The staff cookie is `SameSite=Lax`, so it rides along on
 * a top-level navigation from anywhere, and these downloads write an audit
 * event: a link on another site would record an export in the person's name
 * that they never asked for. `page` is the console path, unprefixed.
 *
 * A browser too old to send `Sec-Fetch-Site` is judged by `Referer` instead.
 * With neither the request is answered: a referrer policy of `no-referrer` is
 * a person's to choose, and a download typed or bookmarked sends neither.
 */
export function redirectForeignNavigation(
	event: Pick<RequestEvent, 'request' | 'locals' | 'url'>,
	page: string
): void {
	if (foreign(event)) redirect(303, localizePath(page, event.locals.locale));
}

function foreign({ request, url }: Pick<RequestEvent, 'request' | 'url'>): boolean {
	const site = request.headers.get('sec-fetch-site');
	if (site !== null) return site === 'cross-site' || site === 'same-site';
	const referer = request.headers.get('referer');
	if (referer === null) return false;
	try {
		return new URL(referer).origin !== url.origin;
	} catch {
		return true;
	}
}
